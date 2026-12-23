import { downloadAttestFile } from "@/lib/attest-download";

export const dynamic = "force-dynamic";

export async function GET(_request: Request, context: { params: Promise<{ date: string }> }) {
  const { date } = await context.params;
  return downloadAttestFile(date, "settlements", false);
}
