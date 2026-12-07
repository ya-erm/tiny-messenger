package main

import "sort"

func adminGraph(tx Tx) M {
	users := tx.Scan("users", 501)
	rows := []M{}
	truncated := len(users) > 500
	if reader, ok := tx.(adminReader); ok {
		rows = reader.AdminRows()
		truncated = truncated || len(rows) >= 20001
	} else {
		for _, bucket := range []string{"rows:Message", "rows:GroupMessage", "operations", "states", "rows:GroupMember"} {
			entries := tx.Entries(bucket, 20001)
			truncated = truncated || len(entries) >= 20001
			for _, entry := range entries {
				rows = append(rows, projectAdminRow(bucket, entry.Value, entry.Key))
			}
		}
	}
	groups := tx.Scan("rows:Group", 501)
	result := summarizeGraph(users[:min(500, len(users))], rows, groups[:min(500, len(groups))])
	result["truncated"] = b(result, "truncated") || truncated || len(groups) > 500
	return result
}
func summarizeGraph(users, rows, groups []M) M {
	nodes, links, messages := map[string]M{}, map[string]M{}, map[string]M{}
	for _, u := range users {
		id := "user:" + s(u, "id")
		nodes[id] = M{"id": id, "kind": "user", "name": u["name"], "avatarUrl": or(publicAvatarURL(u["avatarUrl"]), nil), "avatarBackground": or(u["avatarBackground"], nil), "messages": 0, "deactivatedAt": nullable(u["deactivatedAt"])}
	}
	for _, value := range groups {
		group := get(value, "data")
		if group == nil {
			group = value
		}
		if s(group, "id") == "" {
			continue
		}
		id := "group:" + s(group, "id")
		node := M{"id": id, "kind": "group", "name": or(group["name"], "Группа без профиля"), "avatarUrl": or(publicAvatarURL(group["avatarUrl"]), nil), "avatarBackground": or(group["avatarBackground"], nil), "messages": 0}
		if s(value, "deletedVersion") != "" && (s(value, "aliveVersion") == "" || s(value, "deletedVersion") >= s(value, "aliveVersion")) {
			node["archived"] = true
		}
		nodes[id] = node
	}
	groupNode := func(id string) string {
		key := "group:" + id
		if nodes[key] == nil {
			nodes[key] = M{"id": key, "kind": "group", "name": "Группа без профиля", "avatarUrl": nil, "avatarBackground": nil, "messages": 0}
		}
		return key
	}
	link := func(source, target, kind string) M {
		if source == target || nodes[source] == nil || nodes[target] == nil {
			return nil
		}
		if kind == "direct" && source > target {
			source, target = target, source
		}
		id := source + "|" + target
		edge := links[id]
		if edge == nil {
			edge = M{"id": id, "source": source, "target": target, "kind": kind, "messages": 0, "lastMessageAt": nil}
			if kind == "group" {
				edge["member"] = false
			}
			links[id] = edge
		}
		return edge
	}
	for _, row := range rows {
		bucket := s(row, "bucket")
		if contains([]string{"Message", "GroupMessage", "rows:Message", "rows:GroupMessage", "operations", "states"}, bucket) && s(row, "id") != "" && s(row, "fromUserId") != "" && validUTC(row["at"]) && (bucket != "operations" || s(row, "opType") == "message.create") {
			prefix := "m:"
			if s(row, "groupId") != "" {
				prefix = "g:"
			}
			messages[prefix+s(row, "id")] = row
		}
		if contains([]string{"GroupMember", "rows:GroupMember"}, bucket) && s(row, "groupId") != "" && s(row, "userId") != "" && (s(row, "deletedVersion") == "" || s(row, "aliveVersion") != "" && s(row, "deletedVersion") < s(row, "aliveVersion")) {
			edge := link("user:"+s(row, "userId"), groupNode(s(row, "groupId")), "group")
			if edge != nil && !b(nodes[s(edge, "target")], "archived") {
				edge["member"] = true
			}
		}
	}
	for _, row := range messages {
		sender := "user:" + s(row, "fromUserId")
		if nodes[sender] == nil {
			continue
		}
		var edge M
		if s(row, "groupId") != "" {
			edge = link(sender, groupNode(s(row, "groupId")), "group")
		} else if s(row, "toUserId") != "" {
			edge = link(sender, "user:"+s(row, "toUserId"), "direct")
		}
		if edge == nil {
			continue
		}
		edge["messages"] = n(edge["messages"]) + 1
		if s(edge, "lastMessageAt") == "" || s(row, "at") > s(edge, "lastMessageAt") {
			edge["lastMessageAt"] = row["at"]
		}
		nodes[sender]["messages"] = n(nodes[sender]["messages"]) + 1
		if s(row, "groupId") != "" {
			node := nodes[s(edge, "target")]
			node["messages"] = n(node["messages"]) + 1
		}
	}
	orderedNodes, orderedLinks := []M{}, []M{}
	for _, node := range nodes {
		orderedNodes = append(orderedNodes, node)
	}
	for _, edge := range links {
		if n(edge["messages"]) > 0 || b(edge, "member") {
			orderedLinks = append(orderedLinks, edge)
		}
	}
	sort.Slice(orderedNodes, func(i, j int) bool {
		a, b := orderedNodes[i], orderedNodes[j]
		if s(a, "kind") != s(b, "kind") {
			return s(a, "kind") < s(b, "kind")
		}
		return s(a, "id") < s(b, "id")
	})
	sort.Slice(orderedLinks, func(i, j int) bool {
		a, b := orderedLinks[i], orderedLinks[j]
		if n(a["messages"]) != n(b["messages"]) {
			return n(a["messages"]) > n(b["messages"])
		}
		return s(a, "id") < s(b, "id")
	})
	truncated := len(orderedNodes) > 1000 || len(orderedLinks) > 5000
	orderedNodes = orderedNodes[:min(1000, len(orderedNodes))]
	ids := map[string]bool{}
	for _, node := range orderedNodes {
		ids[s(node, "id")] = true
	}
	visible := []M{}
	for _, edge := range orderedLinks {
		if ids[s(edge, "source")] && ids[s(edge, "target")] && len(visible) < 5000 {
			visible = append(visible, edge)
		}
	}
	return M{"nodes": records(orderedNodes), "links": records(visible), "truncated": truncated, "generatedAt": now()}
}
