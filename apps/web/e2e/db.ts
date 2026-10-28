import postgres from 'postgres';
import './env';

/** Owner-role connection for test assertions only (reads evidence rows across RLS). */
export const sql = postgres(process.env.DATABASE_ADMIN_URL!, { max: 2, onnotice: () => {} });
export async function firmOf(email: string) {
  const [r] = await sql`select m.firm_id from memberships m join "user" u on u.id = m.user_id where u.email = ${email}`;
  return r!.firm_id as string;
}
