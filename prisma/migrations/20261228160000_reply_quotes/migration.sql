-- A reply's selection is immutable. Only the initial replication event needs it.
ALTER TABLE "Message" ADD COLUMN "replyQuote" TEXT;
ALTER TABLE "GroupMessage" ADD COLUMN "replyQuote" TEXT;

DROP TRIGGER "replica_Message_insert";
CREATE TRIGGER "replica_Message_insert" AFTER INSERT ON "Message"
WHEN (SELECT suppress FROM ReplicaControl WHERE id=1)=0
  AND NOT EXISTS(SELECT 1 FROM MutationOperation WHERE entityId=NEW.id AND type='message.create')
  AND (NEW.kind != 'text' OR NEW.replyToId IS NOT NULL OR NEW.text = '')
BEGIN
  INSERT INTO ReplicaChange(operationId,tableName,rowKey,payload,deleted,occurredAt)
  VALUES(lower(hex(randomblob(16))), 'Message', json_array(NEW.id),
    json_object('id',NEW.id,'fromUserId',NEW.fromUserId,'toUserId',NEW.toUserId,
      'senderName',NEW.senderName,'text',NEW.text,'kind',NEW.kind,'sentAt',NEW.sentAt,
      'editedAt',NEW.editedAt,'answerId',NEW.answerId,'answerLabel',NEW.answerLabel,
      'answeredAt',NEW.answeredAt,'clientRequestId',NEW.clientRequestId,'requestHash',NEW.requestHash,
      'replyToId',NEW.replyToId,'replyQuote',NEW.replyQuote),
    false,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
END;

DROP TRIGGER "replica_GroupMessage_insert";
CREATE TRIGGER "replica_GroupMessage_insert" AFTER INSERT ON "GroupMessage"
WHEN (SELECT suppress FROM ReplicaControl WHERE id=1)=0
BEGIN
  INSERT INTO ReplicaChange(operationId,tableName,rowKey,payload,deleted,occurredAt)
  VALUES(lower(hex(randomblob(16))), 'GroupMessage', json_array(NEW.id),
    json_object('id',NEW.id,'groupId',NEW.groupId,'fromUserId',NEW.fromUserId,
      'senderName',NEW.senderName,'text',NEW.text,'sentAt',NEW.sentAt,'editedAt',NEW.editedAt,
      'clientRequestId',NEW.clientRequestId,'requestHash',NEW.requestHash,
      'replyToId',NEW.replyToId,'replyQuote',NEW.replyQuote),
    false,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
END;
