"""Publish browser assets after SAM deploy. Run with the same AWS profile and region."""
import argparse
import json
from pathlib import Path

import boto3

ROOT = Path(__file__).resolve().parents[1]
TYPES = {".js": "text/javascript", ".css": "text/css", ".html": "text/html", ".svg": "image/svg+xml",
         ".md": "text/plain; charset=utf-8", ".json": "application/json"}


def assets():
    web = ROOT / "web"
    for path in sorted(web.rglob("*")):
        key = path.relative_to(web).as_posix()
        if path.suffix in TYPES and key.split("/")[0] not in {"tests", "server.js", "package.json", "index.html"}:
            yield key, path
    yield "methods.md", ROOT / "docs" / "WEB_MODEL_CONTRACT.md"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("stack")
    parser.add_argument("--region", default="ap-southeast-2")
    args = parser.parse_args()
    session = boto3.Session(region_name=args.region)
    stack = session.client("cloudformation").describe_stacks(StackName=args.stack)["Stacks"][0]
    outputs = {item["OutputKey"]: item["OutputValue"] for item in stack["Outputs"]}
    s3 = session.client("s3")

    def put(key, data, mime):
        s3.put_object(Bucket=outputs["Bucket"], Key=key, Body=data, ContentType=mime, CacheControl="no-cache")

    for key, path in assets():
        put(key, path.read_bytes(), TYPES[path.suffix])
    settings = dict(api=outputs["ApiUrl"], client=outputs["ClientId"], auth=outputs["AuthUrl"])
    put("aws-config.json", json.dumps(settings).encode(), TYPES[".json"])
    put("index.html", (ROOT / "web/index.html").read_bytes(), TYPES[".html"])
    print(outputs["SiteUrl"])


if __name__ == "__main__":
    main()

