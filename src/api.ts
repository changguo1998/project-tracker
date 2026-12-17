import type { ApiLog, ApiProject, TaskStatus } from "@/types/main";

/** 构建期烘焙进 bundle 的共享口令；缺失时不带，靠 401 兜底 */
const TOKEN = (import.meta.env.VITE_API_TOKEN as string | undefined) || "";

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const headers: Record<string, string> = {
    ...((init?.headers as Record<string, string> | undefined) ?? {}),
  };
  if (init?.body !== undefined) {
    headers["Content-Type"] = "application/json";
  }
  if (TOKEN) {
    headers["Authorization"] = `Bearer ${TOKEN}`;
  }
  const res = await fetch(path, { ...init, headers });
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    try {
      const body = (await res.json()) as { error?: string };
      if (body && typeof body.error === "string") {
        msg = body.error;
      }
    } catch {
      // 非 JSON 错误体，保留 HTTP 状态字样
    }
    throw new Error(msg);
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

export function getState(): Promise<{
  projects: ApiProject[];
  logs: ApiLog[];
}> {
  return request("/api/state");
}

export function addProject(p: {
  parentID: string | null;
  name: string;
  status?: TaskStatus;
}): Promise<ApiProject> {
  return request("/api/projects", {
    method: "POST",
    body: JSON.stringify(p),
  });
}

export function patchProject(
  id: string,
  p: { name?: string; status?: TaskStatus },
): Promise<ApiProject> {
  return request(`/api/projects/${id}`, {
    method: "PATCH",
    body: JSON.stringify(p),
  });
}

export function deleteProject(id: string): Promise<void> {
  return request(`/api/projects/${id}`, { method: "DELETE" });
}

export function addLog(p: {
  projectID: string;
  date: string;
  summary: string;
  detail: string;
  category?: string | null;
  tags?: string[];
  timeStart?: string | null;
  timeEnd?: string | null;
  done?: boolean;
  urgent?: boolean;
  important?: boolean;
}): Promise<ApiLog> {
  return request("/api/logs", {
    method: "POST",
    body: JSON.stringify(p),
  });
}

export function patchLog(id: string, p: Partial<ApiLog>): Promise<ApiLog> {
  return request(`/api/logs/${id}`, {
    method: "PATCH",
    body: JSON.stringify(p),
  });
}

export function deleteLog(id: string): Promise<void> {
  return request(`/api/logs/${id}`, { method: "DELETE" });
}
