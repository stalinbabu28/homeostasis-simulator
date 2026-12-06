import json
import os
from pathlib import Path
import sys
import unittest
from unittest.mock import MagicMock, patch

from botocore.exceptions import ClientError

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "aws/function"))
import handler


class ExplanationTests(unittest.TestCase):
    def setUp(self):
        run = json.loads((ROOT / "web/v3/demo/headline_mc_R2_seed1_full.json").read_text())
        metrics = run["metrics"]
        summary = {key: run["config"][key] for key in ("controller", "allocator", "seed")}
        summary.update(scenario=run["scenario"],
                       metrics={key: metrics[key] for key in ("peakTemperature", "minGO2", "finalWaterDeficit")},
                       seconds={k: v for k, v in metrics["violationSeconds"].items() if k in handler.PROPERTIES},
                       satisfied={k: v["satisfied"] for k, v in metrics["stl"].items()})
        self.claims = {"sub": "user", "token_use": "access", "cognito:groups": "[Explainers]"}
        self.event = {"requestContext": {"authorizer": {"jwt": {"claims": self.claims}}}, "body": json.dumps(summary)}
        self.db, self.model = MagicMock(), MagicMock()
        self.model.converse.return_value = {"output": {"message": {"content": [{"text": "Run explanation"}]}}}
        self.client = self.enterContext(patch.object(handler.boto3, "client", side_effect={"dynamodb": self.db, "bedrock-runtime": self.model}.__getitem__))
        self.enterContext(patch.dict(os.environ, LIMIT_TABLE="test", MODEL_ID="model"))

    def test_allowed(self):
        response = handler.handler(self.event, None)
        self.assertEqual(json.loads(response["body"]), {"explanation": "Run explanation"})
        self.db.update_item.assert_called_once()
        self.model.converse.assert_called_once()

    def test_access(self):
        self.claims["cognito:groups"] = "[Readers]"
        self.assertEqual(handler.handler(self.event, None)["statusCode"], 403)
        self.claims.clear()
        self.assertEqual(handler.handler(self.event, None)["statusCode"], 401)
        self.client.assert_not_called()

    def test_bad_data(self):
        self.event["body"] = '{"prompt":"free text"}'
        self.assertEqual(handler.handler(self.event, None)["statusCode"], 400)
        self.client.assert_not_called()

    def test_limit(self):
        self.db.update_item.side_effect = ClientError({"Error": {"Code": "ConditionalCheckFailedException"}}, "UpdateItem")
        self.assertEqual(handler.handler(self.event, None)["statusCode"], 429)
        self.model.converse.assert_not_called()

    def test_outage(self):
        self.model.converse.side_effect = ClientError({"Error": {"Code": "ServiceUnavailableException"}}, "Converse")
        self.assertEqual(handler.handler(self.event, None)["statusCode"], 503)

