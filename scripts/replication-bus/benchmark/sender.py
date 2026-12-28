"""Run on the source VPS. Read the isolated MQTT login from stdin only."""
import json
import queue
import secrets
import subprocess
import sys
import threading
import time
import zipfile

import paho.mqtt.client as mqtt

cfg = json.load(sys.stdin)
samples = cfg.pop("samples", None)
acks = queue.Queue()
subscribed = threading.Event()
client = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2, protocol=mqtt.MQTTv5)
client.username_pw_set(cfg["username"], cfg["password"])
client.tls_set()
client.on_connect = lambda c, u, flags, reason, props: c.subscribe("shadow/acks", 1)
client.on_subscribe = lambda *args: subscribed.set()
client.on_message = lambda c, u, m: acks.put(json.loads(m.payload))
client.connect(cfg["host"], 8883)
client.loop_start()
source = zipfile.ZipFile(sys.argv[0]).read("send.mjs").decode()
with subprocess.Popen(["docker", "exec", "-i", sys.argv[1], "node", "--input-type=module",
                       "-e", source, sys.argv[2]], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                      text=True) as worker:
    try:
        assert worker.stdout.readline().strip() == "ready" and subscribed.wait(5)
        print("ready", flush=True)
        if not samples:
            while not acks.get(timeout=25).get("ready"):
                pass
        sent = {}
        for index in range(20):
            key = samples[index] if samples else secrets.token_hex(12)
            payload = json.dumps(dict(id=key, pad="x"*210), separators=(",", ":"))
            worker.stdin.write(payload + chr(10))
            worker.stdin.flush()
            start = time.time_ns() // 1000000
            msg = client.publish("shadow/webhook" if samples else "shadow/events", payload, qos=1)
            result = json.loads(worker.stdout.readline())
            assert result["id"] == key
            sent[key] = {"mqtt": start, "ymq": result["start"]}
            msg.wait_for_publish(3)
            time.sleep(2 if samples and index == 0 else 0.75 if samples else 0.25)
        if not samples:
            client.publish("shadow/events", '{"stop":true}', qos=1).wait_for_publish(3)
        seen = set()
        until = time.monotonic() + 18
        while time.monotonic() < until and len(seen) < 2 * len(sent):
            try:
                ack = acks.get(timeout=1)
            except queue.Empty:
                continue
            key, path = ack.get("id"), ack.get("path")
            if key in sent and path in sent[key] and (key,path) not in seen:
                seen.add((key,path))
                print(path, list(sent).index(key), ack["at"] - sent[key][path], ack.get("first", "-"), flush=True)
        print("received", len(seen), "of", len(sent)*2)
    finally:
        worker.stdin.close()
        client.disconnect()
        client.loop_stop()
