import { json, requireUser, route } from "@/lib/http";

export const GET = route(async (req) => json({ user: await requireUser(req) }));
