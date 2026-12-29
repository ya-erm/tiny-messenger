"""Authenticated MQTT delivery to the local replication handler."""
import json
import hmac
import os
import re
import threading
import time
from http.client import HTTPConnection, HTTPException

from cryptography.hazmat.primitives.ciphers.aead import AESGCM
import paho.mqtt.client as mqtt

NODE = os.environ.get("TM_MQTT_NODE", "vps-1")
PORT = {"vps-1": 3000, "vps-2": 3138}[NODE]
TOPIC = "tm/v1/" + NODE
ready = threading.Event()


def signal_inbox(token, state):
    stamp = f"{int(time.time())}.{os.urandom(16).hex()}"
    signature = hmac.digest(token.encode(), f"tm/receiver/v1/{state}/{stamp}".encode(), "sha256").hex()
    conn = HTTPConnection("127.0.0.1", PORT, timeout=2)
    try:
        conn.request("POST", "/api/internal/replication/wake", headers={
            "X-TM-Wake": stamp + "." + signature, "X-TM-Receiver": state})
        return conn.getresponse().status == 204
    except (OSError, HTTPException):
        return False
    finally:
        conn.close()


def monitor(token):
    while True:
        if ready.is_set():
            signal_inbox(token, "online")
        time.sleep(5)


def disconnected(client, userdata, *args):
    ready.clear()
    signal_inbox(userdata[1], "offline")


def commit(frame, token):
    if NODE == "vps-1" and frame == {"kind": "wake"}:
        if not signal_inbox(token, "wake"):
            raise ValueError("listener unavailable")
        return "wake"
    if frame == {"kind": "probe"}:
        return "probe"
    if (frame.get("kind"), frame.get("from"), frame.get("to")) != ("events", "yandex-1", NODE):
        raise ValueError("invalid route")
    conn = HTTPConnection("127.0.0.1", PORT, timeout=5)
    try:
        conn.request("POST", "/api/internal/replication/push",
                     json.dumps(frame, ensure_ascii=False, separators=(",", ":")).encode(),
                     {"Content-Type": "application/json", "X-TM-Replication-Key": token})
        response = conn.getresponse()
        if response.status != 200:
            raise ValueError("rejected")
        result = json.loads(response.read(4096))
        if result.get("ok") is not True or result["data"]["processed"] != 1:
            raise ValueError("unconfirmed")
        return "committed"
    finally:
        conn.close()


def receive(client, settings, msg):
    if msg.retain or msg.topic != TOPIC or not 28 < len(msg.payload) <= 256 * 1024:
        return
    try:
        cipher, token = settings
        packet = json.loads(cipher.decrypt(msg.payload[:12], msg.payload[12:], TOPIC.encode()))
        if not time.time() <= packet["expires"] <= time.time() + 30:
            return
        if not re.fullmatch(r"tm/v1/ack/tm-[0-9a-f]{20}", packet["reply"]):
            return
        if not re.fullmatch("[0-9a-f]{64}", packet["receipt"]):
            return
        status = commit(packet["frame"], token)
        client.publish(packet["reply"], packet["receipt"], qos=1)
        print(status, flush=True)
    except Exception as exc:
        print("unconfirmed", type(exc).__name__, flush=True)


def subscribed(client, userdata, mid, reasons, properties):
    if not reasons or any(reason.is_failure for reason in reasons):
        raise RuntimeError("subscription refused")
    ready.set()
    print("subscribed", flush=True)


if __name__ == "__main__":
    with open(os.path.join(os.environ["CREDENTIALS_DIRECTORY"], "emqx")) as stream:
        config = json.load(stream)
    receiver = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2, client_id="tm-" + NODE,
                           userdata=(AESGCM(bytes.fromhex(config["key"])), config["localToken"]))
    receiver.username_pw_set(config["username"], config["password"])
    receiver.tls_set()
    receiver.reconnect_delay_set(2, 120)
    receiver.on_connect = lambda c, *args: c.subscribe(TOPIC, qos=1)
    receiver.on_subscribe = subscribed
    receiver.on_message = receive
    if NODE == "vps-1":
        receiver.on_disconnect = disconnected
        threading.Thread(target=monitor, args=(config["localToken"],), daemon=True).start()
    receiver.connect_async(config["host"], 8883, keepalive=120)
    receiver.loop_forever(retry_first_connection=True)
