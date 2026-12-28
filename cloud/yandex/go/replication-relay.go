package main

import "context"

func relayEvent(tx Tx, key string, event M) bool {
	if tx.Get("replication-index", key) != nil {
		return false
	}
	appendReplication(tx, key, event)
	return true
}

func (sv *Service) relayEvent(ctx context.Context, key string, event M) bool {
	return sv.transaction(ctx, false, func(tx Tx) any { return relayEvent(tx, key, event) }).(bool)
}

func (sv *Service) relayDirectory(ctx context.Context, directory M) bool {
	return sv.transaction(ctx, false, func(tx Tx) any {
		changed := false
		for _, value := range list(directory, "users") {
			input := m(value)
			id := s(input, "id")
			user := tx.Get("users", id)
			if user == nil {
				continue
			}
			if relayEvent(tx, "user:"+id, M{"type": "user", "user": user}) {
				changed = true
			}
			for _, value := range get(input, "identity") {
				op := parseIdentity(m(value))
				if relayEvent(tx, "identity:"+s(op, "id"), M{"type": "identity", "operation": op}) {
					changed = true
				}
			}
			if op := get(input, "externalIdentity"); op != nil {
				if relayEvent(tx, "external:"+s(op, "id"), M{"type": "external", "operation": op}) {
					changed = true
				}
			}
		}
		for _, value := range list(directory, "receipts") {
			receipt := m(value)
			key := "receipt:relay:" + sha(encode(receipt))
			if relayEvent(tx, key, merge(receipt, M{"type": "receipt"})) {
				changed = true
			}
		}
		return changed
	}).(bool)
}

func (sv *Service) relayContact(ctx context.Context, input M) bool {
	op := parseContact(input)
	return sv.transaction(ctx, false, func(tx Tx) any {
		owner, contact := s(op, "ownerId"), s(op, "userId")
		peer := tx.Get("users", contact)
		if tx.Get("users", owner) == nil || peer == nil {
			fail(409, "contact_dependencies_missing", "Сначала передайте пользователя")
		}
		key := owner + ":" + contact
		previous := tx.Get("contact-versions", key)
		state := copyMap(tx.Get("user-state", owner))
		contacts := A{}
		for _, value := range list(state, "contacts") {
			existing := m(value)
			if s(existing, "userId") != contact {
				contacts = append(contacts, existing)
				continue
			}
			if previous == nil {
				previous = M{"at": existing["updatedAt"], "id": ""}
			}
			if !own(op, "alias") {
				op["alias"] = existing["alias"]
			}
		}
		if s(previous, "at")+"|"+s(previous, "id") >= s(op, "at")+"|"+s(op, "id") {
			return false
		}
		if !b(op, "deleted") {
			contacts = append(contacts, M{"userId": contact, "user": publicUser(peer), "alias": op["alias"], "createdAt": op["createdAt"], "updatedAt": op["at"]})
		}
		state["contacts"] = contacts
		tx.Put("contact-versions", key, op)
		tx.Put("user-state", owner, state)
		tx.AddFeed(owner, tx.NextSequence(), M{"type": "snapshot.required"})
		return relayEvent(tx, "contact:"+s(op, "id"), M{"type": "contact", "contact": op})
	}).(bool)
}
