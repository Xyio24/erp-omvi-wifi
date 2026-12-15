import { sql } from "drizzle-orm";
import type { DbOrTx } from "./index";
import { inboxConversations, inboxMessages } from "./schema/inbox";

/**
 * Retensi kotak masuk WhatsApp: hapus pesan yang diterima sebelum `cutoff`, lalu percakapan yang
 * sudah tidak punya pesan dan tidak aktif sejak batas itu. Dipakai job harian worker dan tes API.
 * Idempoten: dijalankan ulang tidak menghapus apa pun lagi.
 */
export async function purgeInboxBefore(tx: DbOrTx, cutoff: Date): Promise<{ messages: number; conversations: number }> {
  const del = await tx.delete(inboxMessages).where(sql`${inboxMessages.receivedAt} < ${cutoff}`).returning({ id: inboxMessages.id });
  const convs = await tx
    .delete(inboxConversations)
    .where(
      sql`${inboxConversations.lastMessageAt} < ${cutoff} and not exists (select 1 from inbox_messages m where m.conversation_id = ${inboxConversations.id})`,
    )
    .returning({ id: inboxConversations.id });
  return { messages: del.length, conversations: convs.length };
}
