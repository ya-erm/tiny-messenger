import { ApiError } from "@/lib/api";

// Each key identifies an existing attachment. Null removes it, a new ID
// replaces it in place. Other attachments are left alone.
export function planAttachmentEdit(body: Record<string, unknown>, current: { id: string }[], limit: number) {
  const { attachmentReplacements = {}, addedAttachmentIds = [] } = body;
  const invalid = () => new ApiError(422, "invalid_attachments", "Некорректный список вложений или превышен лимит файлов");
  if (!attachmentReplacements || typeof attachmentReplacements !== "object" || Array.isArray(attachmentReplacements)
    || !Array.isArray(addedAttachmentIds)) throw invalid();
  const changes = Object.entries(attachmentReplacements);
  const uploads = [...changes.map(([, id]) => id).filter(id => id !== null), ...addedAttachmentIds];
  if (uploads.some(id => typeof id !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id))
    || new Set(uploads).size !== uploads.length) throw invalid();
  if (changes.some(([from]) => !current.some(file => file.id === from))) {
    throw new ApiError(409, "attachment_changed", "Вложения изменились. Откройте сообщение заново.");
  }
  const count = current.length - changes.length + uploads.length;
  if (count > limit && count > current.length) throw invalid();
  if (typeof body.text !== "string" || (!body.text.trim() && !count)) {
    throw new ApiError(422, "invalid_text", "Введите текст или прикрепите файл");
  }
  return {
    detached: changes.map(([from]) => from),
    uploads: uploads as string[],
    replacedBy: new Map<string, string>(changes.filter(([, to]) => to !== null).map(([from, to]) => [to, from])),
  };
}
