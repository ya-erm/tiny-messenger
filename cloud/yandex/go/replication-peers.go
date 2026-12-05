package main

func legacyReplicationPeer(config M) string {
	return str(or(config["peerID"], "vps-1"))
}

func replicationPeerKey(config M, source string) string {
	if !originRE.MatchString(source) {
		return ""
	}
	if own(config, "peerKeys") {
		// An explicitly empty map revokes the legacy peers too.
		return s(get(config, "peerKeys"), source)
	}
	if source == legacyReplicationPeer(config) {
		return s(config, "replicationSecret")
	}
	if source == "vps-2" {
		return s(config, "secondaryKey")
	}
	return ""
}

func replicationRelayEnabled(config M) bool {
	return own(config, "peerKeys") || len(s(config, "secondaryKey")) >= 32
}

func canAcknowledgeTelemetry(config M, source string) bool {
	if own(config, "peerKeys") {
		return source == s(config, "telemetryAckPeer")
	}
	return source == legacyReplicationPeer(config)
}
