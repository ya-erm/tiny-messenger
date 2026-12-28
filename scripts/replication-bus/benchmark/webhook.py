"""Paired on-demand handlers. Deploy separately for HTTP and YMQ without IAM roles."""
import base64
import json
import os
import time

import paho.mqtt.publish as publish

first = True


def sample(event, path):
    if path == "ymq":
        message, = event["messages"]
        details = message["details"]
        arn = os.environ["TEST_QUEUE_ARN"]
        if details["queue_id"] != arn or ":tm-shadow-" not in arn:
            raise ValueError("Unexpected queue")
        raw = details["message"]["body"]
    elif path == "mqtt" and event.get("httpMethod") == "POST":
        raw = event["body"]
        if len(raw) > 2048:
            raise ValueError("Body too large")
        if event.get("isBase64Encoded"):
            raw = base64.b64decode(raw, validate=True)
    else:
        raise ValueError("Unexpected transport")
    data = json.loads(raw)
    if isinstance(data, dict) and "payload" in data:
        data = data["payload"]
    if isinstance(data, str):
        data = json.loads(data)
    key = data["id"]
    if not isinstance(key, str) or data != {"id": key, "pad": "x" * 210}:
        raise ValueError("Unexpected sample")
    if key not in json.loads(os.environ["SAMPLES"]) or time.time() > int(os.environ["EXPIRES"]):
        raise ValueError("Sample outside test")
    return key


def handler(event, context):
    global first
    entered = time.time_ns() // 1_000_000
    path = os.environ["TRANSPORT"]
    try:
        key = sample(event, path)
    except (ValueError, KeyError, TypeError):
        if path == "mqtt":
            return {"statusCode": 403, "body": "Rejected"}
        raise
    config = json.loads(os.environ["BROKER"])
    ack = dict(id=key, path=path, at=entered, first=first)
    first = False
    publish.single("shadow/acks", json.dumps(ack), qos=1, hostname=config["host"], port=8883,
                   tls={}, auth={"username": config["username"], "password": config["password"]})
    return {"statusCode": 200, "body": "OK"}
