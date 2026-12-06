import json
import logging
import os
import re
import time

import boto3
from botocore.exceptions import ClientError

PROPERTIES = ("S1", "S2", "S3", "S4", "S5")
PROMPT = """Explain this synthetic homeostasis simulation in at most 120 words.
Use only supplied measurements. peakTemperature is core temperature in degrees Celsius,
minGO2 is minimum muscle oxygen margin in mL O2/min, finalWaterDeficit is litres.
S1 concerns muscle oxygen, S2 core temperature over 39 C, S3 kidney flow,
S4 cooling in recovery and S5 the blood-flow budget. Seconds are violation durations.
A missing value means unknown. Preserve units and distinguish observations from
possible causes. Do not infer clinical outcomes or offer medical advice."""


def validate(data):
    if not isinstance(data, dict) or set(data) != {"scenario", "controller", "seed", "allocator", "metrics", "seconds", "satisfied"}:
        return False
    if not all(isinstance(data[k], str) and re.fullmatch(r"[A-Za-z0-9_.-]{1,100}", data[k]) for k in ("scenario", "allocator")):
        return False
    if data["controller"] not in ("R0", "R1", "R2", "R3", "R4") or type(data["seed"]) is not int or data["seed"] < 1:
        return False
    for key, allowed in (("metrics", ("peakTemperature", "minGO2", "finalWaterDeficit")), ("seconds", PROPERTIES), ("satisfied", PROPERTIES)):
        group = data[key]
        if not isinstance(group, dict) or set(group) - set(allowed):
            return False
        for value in group.values():
            if value is None:
                continue
            if key == "satisfied":
                if type(value) is not bool:
                    return False
            elif type(value) not in (int, float) or not -1e12 < value < 1e12 or (key == "seconds" and value < 0):
                return False
    return any(v is not None for v in data["metrics"].values())


def reply(status, **body):
    return {"statusCode": status, "headers": {"content-type": "application/json", "cache-control": "no-store"}, "body": json.dumps(body)}


def handler(event, context):
    if event.get("routeKey") == "GET /config":
        return reply(200, client=os.environ["CLIENT"], auth=os.environ["AUTH"], api=os.environ["API"])
    claims = event.get("requestContext", {}).get("authorizer", {}).get("jwt", {}).get("claims", {})
    if claims.get("token_use") != "access" or not claims.get("sub"):
        return reply(401, error="Sign in to explain this run.")
    groups = claims.get("cognito:groups", "")
    if isinstance(groups, str):
        groups = groups.strip("[]").replace(",", " ").split()
    if "Explainers" not in groups:
        return reply(403, error="Your account needs the Explainers group.")
    raw = event.get("body") or ""
    if event.get("isBase64Encoded") or len(raw) > 4096:
        return reply(413, error="Run summary exceeds the supported size.")
    try:
        data = json.loads(raw)
        if not validate(data):
            raise ValueError()
    except (ValueError, RecursionError):
        return reply(400, error="Invalid run summary.")
    minute = int(time.time()) // 60
    try:
        boto3.client("dynamodb").update_item(
            TableName=os.environ["LIMIT_TABLE"], Key={"id": {"S": f'{claims["sub"]}/{minute}'}},
            UpdateExpression="SET expiresAt = :ttl ADD requests :one",
            ConditionExpression="attribute_not_exists(requests) OR requests < :cap",
            ExpressionAttributeValues={":ttl": {"N": str((minute + 2) * 60)}, ":one": {"N": "1"}, ":cap": {"N": "5"}})
        result = boto3.client("bedrock-runtime").converse(
            modelId=os.environ["MODEL_ID"], system=[{"text": PROMPT}],
            messages=[{"role": "user", "content": [{"text": json.dumps(data)}]}],
            inferenceConfig={"maxTokens": 240, "temperature": 0.2})
        answer = " ".join(block["text"] for block in result["output"]["message"]["content"] if block.get("text"))
        if answer:
            return reply(200, explanation=answer)
    except ClientError as exc:
        code = exc.response["Error"]["Code"]
        if code == "ConditionalCheckFailedException":
            return reply(429, error="Request limit reached. Retry next minute.")
        logging.warning("Explanation service error %s", code)
    return reply(503, error="Explanation unavailable. Please retry.")

