"""Private Python 3.12 Cloud Function for paired, synthetic delivery samples."""
import json
import os
import queue
import threading
import time

import paho.mqtt.client as mqtt


def handler(event, context):
    entered = time.time_ns() // 1_000_000
    config = json.loads(os.environ["BROKER"])
    packets = queue.Queue()
    triggered = "messages" in event
    if triggered:
        for message in event["messages"]:
            details = message["details"]
            arn = os.environ["TEST_QUEUE_ARN"]
            if details["queue_id"] != arn or ":tm-shadow-" not in arn:
                raise ValueError("Expected a benchmark queue")
            packets.put((entered, json.loads(details["message"]["body"])))
    elif event.get("mode") != "listen":
        raise ValueError("Expected a listener invocation")

    client = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2, protocol=mqtt.MQTTv5)
    client.username_pw_set(config["username"], config["password"])
    client.tls_set()
    ready = threading.Event()

    def connected(c, userdata, flags, reason, props):
        if reason.is_failure:
            return
        if triggered:
            ready.set()
        else:
            c.subscribe("shadow/events", 1)

    def receive(c, userdata, msg):
        packets.put((time.time_ns() // 1_000_000, json.loads(msg.payload)))

    def send(data):
        result = client.publish("shadow/acks", json.dumps(data), qos=1)
        result.wait_for_publish(4)
        if not result.is_published():
            raise TimeoutError("No MQTT acknowledgement")

    client.on_connect = connected
    client.on_subscribe = lambda *args: ready.set()
    client.on_message = receive
    client.connect(config["host"], 8883)
    client.loop_start()
    try:
        if not ready.wait(6):
            raise TimeoutError("Broker connection")
        if not triggered:
            send({"ready": True})
        count = 0
        until = time.monotonic() + 32
        while time.monotonic() < until:
            try:
                at, data = packets.get(timeout=0.5)
            except queue.Empty:
                if triggered:
                    break
                continue
            if data.get("stop"):
                break
            send({"id": data["id"], "path": "ymq" if triggered else "mqtt", "at": at})
            count += 1
            if triggered and packets.empty():
                break
        return {"ok": True, "count": count}
    finally:
        client.disconnect()
        client.loop_stop()
