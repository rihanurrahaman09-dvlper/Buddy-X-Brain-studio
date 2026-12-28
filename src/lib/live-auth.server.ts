import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";
import { getUniversalRules } from "./universal-knowledge.server";
import {
  parseTaggedMemory,
  defaultSettings,
  settingsSchema,
  type BotGender,
  type VoiceTuning,
} from "./workspace";

export type ActiveVoiceTurn = {
  role: "user" | "assistant";
  text: string;
  created_at?: string;
};

export type VoiceSessionAuth = {
  contextJson: string;
  db: SupabaseClient<Database>;
  userId: string;
  userEmail: string;
  botGender: BotGender;
  voiceTuning: VoiceTuning;
  preferredLanguage: string;
  activeTopicId: string | null;
  activeTopicTitle: string | null;
  activeTopicHistory: ActiveVoiceTurn[];
  existingMemories: string[];
};

export async function authorizeVoiceSession(
  token: string,
  options: { topicId?: string | null } = {},
): Promise<VoiceSessionAuth> {
  const rawUrl =
    process.env["SUPABASE_URL"] ||
    process.env["VITE_SUPABASE_URL"] ||
    import.meta.env?.["VITE_SUPABASE_URL"];
  const rawKey =
    process.env["SUPABASE_PUBLISHABLE_KEY"] ||
    process.env["VITE_SUPABASE_PUBLISHABLE_KEY"] ||
    import.meta.env?.["VITE_SUPABASE_PUBLISHABLE_KEY"];
  const url =
    rawUrl && !rawUrl.includes("lovable.cloud")
      ? rawUrl
      : "https://vgewvsifmenzgjklilib.supabase.co";
  const key =
    rawUrl && !rawUrl.includes("lovable.cloud") && rawKey
      ? rawKey
      : "sb_publishable_xzErg1NIVsxZInwJxz6xoQ_9QgZ-j60";
  if (!url || !key) throw new Error("Voice account access is unavailable.");
  const db = createClient<Database>(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      headers: { Authorization: `Bearer ${token}` },
      fetch: (input, init) => {
        const headers = new Headers(init?.headers);
        headers.set("apikey", key);
        if (headers.get("Authorization") === `Bearer ${key}` && key.startsWith("sb_")) {
          headers.delete("Authorization");
        }
        return fetch(input, { ...init, headers });
      },
    },
  });
  const { data, error } = await db.auth.getUser(token);
  if (error || !data.user) throw new Error("Please sign in again before starting voice.");
  const userId = data.user.id;
  const userEmail = data.user.email ?? "";
  const requestedTopicId =
    typeof options.topicId === "string" && options.topicId.trim().length > 0
      ? options.topicId.trim()
      : null;

  const [profile, memories, reminders, tasks, ws, recentMsgs, activeTopicRow, activeTopicMsgs] =
    await Promise.all([
      db.from("profiles").select("name,nickname").eq("id", userId).maybeSingle(),
      db
        .from("memories")
        .select("id,content")
        .eq("user_id", userId)
        .order("created_at", { ascending: false })
        .limit(60),
      db
        .from("reminders")
        .select("id,title,due_at,recurrence")
        .eq("user_id", userId)
        .eq("done", false)
        .order("due_at")
        .limit(25),
      db
        .from("planner_tasks")
        .select("title,day,done")
        .eq("user_id", userId)
        .order("day", { ascending: false })
        .limit(30),
      db.from("workspace_settings").select("settings").eq("user_id", userId).maybeSingle(),
      db
        .from("messages")
        .select("role,content,topic_id,created_at")
        .eq("user_id", userId)
        .order("created_at", { ascending: false })
        .limit(18),
      requestedTopicId
        ? db
            .from("topics")
            .select("id,title")
            .eq("id", requestedTopicId)
            .eq("user_id", userId)
            .maybeSingle()
        : Promise.resolve({ data: null, error: null }),
      requestedTopicId
        ? db
            .from("messages")
            .select("role,content,created_at")
            .eq("topic_id", requestedTopicId)
            .eq("user_id", userId)
            .order("created_at", { ascending: false })
            .limit(30)
        : Promise.resolve({ data: [], error: null }),
    ]);

  for (const result of [profile, memories, reminders, tasks, ws, recentMsgs]) {
    if (result.error) throw new Error("Could not read your assistant context.");
  }

  const validTopicId = activeTopicRow?.data?.id ?? null;
  const activeTopicTitle = activeTopicRow?.data?.title ?? null;
  const activeTopicHistory: ActiveVoiceTurn[] = validTopicId
    ? [...(activeTopicMsgs?.data ?? [])]
        .reverse()
        .filter((m): m is typeof m & { role: "user" | "assistant" } => {
          return m.role === "user" || m.role === "assistant";
        })
        .map((m) => ({
          role: m.role,
          text: m.content
            .replace(/\n<!--actions:.*-->$/s, "")
            .trim()
            .slice(0, 500),
          created_at: m.created_at,
        }))
        .filter((m) => m.text.length > 0)
    : [];

  const settings = settingsSchema.parse(ws.data?.settings ?? defaultSettings);
  const personalMemories = (memories.data ?? []).filter(
    (m) => parseTaggedMemory(m.content).tag !== "UNIVERSAL",
  );
  const sharedUniversalRules = getUniversalRules();
  const mergedUniversalRules = Array.from(
    new Set([...sharedUniversalRules, ...settings.aiCalibration.universalRules]),
  ).slice(0, 30);

  const crossChatRecent = (recentMsgs.data ?? [])
    .filter((m) => !validTopicId || m.topic_id !== validTopicId)
    .slice(0, 8)
    .reverse()
    .map((m) => ({
      role: m.role,
      text: m.content.replace(/\n<!--actions:.*-->$/s, "").slice(0, 220),
    }));

  const contextJson = JSON.stringify({
    name: profile.data?.nickname || profile.data?.name || "friend",
    fullName: profile.data?.name || "friend",
    userInfo: settings.userInfo,
    aiCalibration: {
      ...settings.aiCalibration,
      universalRules: mergedUniversalRules,
    },
    memories: personalMemories,
    reminders: reminders.data,
    tasks: tasks.data,
    activeTopic: validTopicId ? { id: validTopicId, title: activeTopicTitle } : null,
    recentOtherChats: crossChatRecent,
  });
  return {
    contextJson,
    db,
    userId,
    userEmail,
    botGender: settings.botGender,
    voiceTuning: settings.voiceTuning,
    preferredLanguage: settings.userInfo.preferredLanguage.trim() || "English",
    activeTopicId: validTopicId,
    activeTopicTitle,
    activeTopicHistory,
    existingMemories: personalMemories.map((m) => m.content),
  };
}

export async function authorizeVoice(token: string) {
  const session = await authorizeVoiceSession(token);
  return session.contextJson;
}
