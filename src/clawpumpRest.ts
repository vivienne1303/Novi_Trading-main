import fetch from "node-fetch";

// ClawPump's documented, versioned Partner API — plain REST, just a Bearer
// cpk_ header. This is the STABLE surface (unlike the undocumented "direct
// backend" MCP access that gave us a 404 earlier). Docs: https://clawpump.tech/developers
const BASE_URL = (process.env.CLAWPUMP_API_BASE || "https://clawpump.tech/api/v1").replace(/\/$/, "");

async function request<T>(
  cpkKey: string,
  method: "GET" | "POST" | "DELETE",
  path: string,
  body?: unknown
): Promise<T> {
  const res = await fetch(`${BASE_URL}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${cpkKey}`,
      "Content-Type": "application/json",
    },
    body: body ? JSON.stringify(body) : undefined,
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(
      `ClawPump API ${method} ${path} failed: ${res.status} ${res.statusText} — ${JSON.stringify(data)}`
    );
  }
  return data as T;
}

export interface ClawpumpAgent {
  id: string;
  name: string;
  status: string;
  walletAddress: string;
  skills: string[];
  model: string;
}

/** Lists every agent owned by this cpk_ key. */
export async function listAgents(cpkKey: string): Promise<ClawpumpAgent[]> {
  const data = await request<{ agents: ClawpumpAgent[] }>(cpkKey, "GET", "/agents");
  return data.agents;
}

/** Finds an agent by name (case-insensitive) — e.g. "Novi". */
export async function findAgentByName(
  cpkKey: string,
  name: string
): Promise<ClawpumpAgent | null> {
  const agents = await listAgents(cpkKey);
  return agents.find((a) => a.name.toLowerCase() === name.toLowerCase()) ?? null;
}

/**
 * Sends a chat message to an agent and runs one full agent turn. The model
 * may invoke real tools (including creating automations or swaps) before
 * replying. Can take tens of seconds — this can throw on timeout for slow
 * turns; the caller should use a generous timeout via node-fetch's options
 * if that becomes an issue.
 */
export async function chatWithAgent(
  cpkKey: string,
  agentId: string,
  message: string
): Promise<string> {
  const data = await request<{ content: string }>(cpkKey, "POST", `/agents/${agentId}/chat`, {
    message,
  });
  return data.content;
}

export interface ClawpumpAutomation {
  id: string;
  agentId: string;
  name: string;
  description: string | null;
  status: string;
  triggerType: string;
  actionType: string;
  runCount: number;
  lastTriggeredAt: string | null;
  createdAt: string;
  updatedAt: string;
  // The docs only confirm these fields exist; the full trigger/action
  // condition shape is undocumented ("forwarded verbatim"). We read it
  // raw here so we can inspect whatever ClawPump actually returns.
  [key: string]: unknown;
}

/** Lists all automations for one agent — this is how we'll discover the real schema. */
export async function listAutomations(
  cpkKey: string,
  agentId: string
): Promise<ClawpumpAutomation[]> {
  const data = await request<{ automations: ClawpumpAutomation[] }>(
    cpkKey,
    "GET",
    `/automations?agent_id=${agentId}`
  );
  return data.automations ?? (data as unknown as ClawpumpAutomation[]);
}

/**
 * Creates an automation directly, once we know the real schema from
 * inspecting one created via chat. The body is forwarded verbatim by
 * ClawPump, so this is intentionally untyped until we've confirmed the
 * real shape.
 */
export async function createAutomation(
  cpkKey: string,
  body: Record<string, unknown>
): Promise<ClawpumpAutomation> {
  return request<ClawpumpAutomation>(cpkKey, "POST", "/automations", body);
}

export async function deleteAutomation(cpkKey: string, automationId: string): Promise<void> {
  await request(cpkKey, "DELETE", `/automations/${automationId}`);
}
