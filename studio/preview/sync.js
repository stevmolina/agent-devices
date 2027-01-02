let revision, binding;
const endpoint = "/studio-api/";
const readDeadline = 12000;
export async function readWorkspace() {
  const res = await fetch(endpoint + "workspace", {
    cache: "no-store",
    signal: AbortSignal.timeout(readDeadline),
  });
  // An unconfigured coordinator also returns 401 from the MCP middleware.
  if (res.status === 401 && res.headers.get("X-Studio-Auth") === "workos")
    return null;
  if (!res.ok)
    throw Object.assign(
      Error(
        res.status === 403
          ? "Your workspace access has changed."
          : "Workspace unavailable. Try again later.",
      ),
      { status: res.status },
    );
  return res.json();
}
export async function connect() {
  const data = await readWorkspace();
  if (!data) return;
  revision = data.revision;
  binding = data.binding;
  return data;
}
export async function checkSession() {
  try {
    const data = await readWorkspace();
    if (data && data.binding === binding) return data.revision !== revision;
    location.replace("/");
  } catch (error) {
    // A disconnected tab should keep its workspace until access is checked.
    if ([401, 403].includes(error.status)) location.replace("/");
  }
  return false;
}
async function write(path, body, type, method) {
  const res = await fetch(endpoint + path, {
    method,
    headers: { "X-Studio": binding, "Content-Type": type },
    body,
  });
  if ([401, 403].includes(res.status)) location.replace("/");
  if (!res.ok)
    throw Error(
      res.status === 409
        ? "Changed on another device. Reload before editing."
        : res.status === 413
          ? "Storage limit reached. Choose smaller files."
          : "Could not save. Your previous version is unchanged.",
    );
  return res.json();
}
export async function upload(files) {
  const clips = [];
  for (const file of files) {
    const { id } = await write(
      "clips",
      file,
      /\.mp4$/i.test(file.name) ? "video/mp4" : "video/webm",
      "POST",
    );
    clips.push({ name: file.name, id });
  }
  return clips;
}
export function importedProject({
  name,
  templates,
  builds,
  sandboxes,
  max,
  budget,
  report,
}) {
  // Only preview configuration and QA data cross the local vault boundary.
  return {
    id: crypto.randomUUID(),
    name,
    templates,
    builds,
    sandboxes,
    max,
    budget,
    report,
  };
}
export async function persist({ workspace, current, projects }) {
  const result = await write(
    "workspace",
    JSON.stringify({ revision, state: { workspace, current, projects } }),
    "application/json",
    "PUT",
  );
  revision = result.revision;
}
export async function endSession() {
  const res = await fetch(endpoint + "logout", { method: "POST" });
  if (!res.ok) throw Error("Sign-out incomplete. Retry before leaving.");
  location.replace("/");
}

export async function liveRequest(action) {
  try {
    const response = await fetch(endpoint + "live", {
      method: action ? "POST" : "GET",
      cache: "no-store",
      redirect: "error",
      headers: { "X-Studio": binding, "Content-Type": "application/json" },
      body: action ? JSON.stringify(action) : undefined,
      signal: action ? undefined : AbortSignal.timeout(readDeadline),
    });
    if ([401, 403].includes(response.status))
      throw Error("Access changed. Reload to check your account.");
    if (!response.ok)
      throw Error(
        response.status === 413
          ? "Recording exceeds private storage limits."
          : "Device unavailable. Refresh to check the session before retrying.",
      );
    return action?.op === "screen" ? response.blob() : await response.json();
  } catch (error) {
    if (error.name === "TimeoutError")
      throw Error("Checking your devices took too long. Try again.");
    throw error;
  }
}

export function saveCapture({ task, lease }, blob) {
  return write(
    "clips?" + new URLSearchParams({ task, lease }),
    blob,
    blob.type.startsWith("video/mp4") ? "video/mp4" : "video/webm",
    "POST",
  );
}

export async function savedFrame(id) {
  const response = await fetch(
    endpoint + "live/frames/" + encodeURIComponent(id),
    {
      cache: "no-store",
      redirect: "error",
      headers: { "X-Studio": binding },
    },
  );
  if (!response.ok) throw Error("Saved screen unavailable");
  return createImageBitmap(await response.blob());
}

export async function beta(path, input, signal) {
  const response = await fetch(endpoint + "beta/" + path, {
    method: input ? "POST" : "GET",
    headers: { "X-Studio": binding, "Content-Type": "application/json" },
    body: input ? JSON.stringify(input) : undefined,
    cache: "no-store",
    redirect: "error",
    signal,
  });
  if (!response.ok)
    throw Error(
      response.status === 429
        ? "Capacity reached. Check recent runs before retrying."
        : response.status === 400
          ? "Enter relative file names, one per line."
          : "Linux QA unavailable. Reload to check your access.",
    );
  return response.json();
}

export async function betaViewer(
  path,
  { tab, input, signal, frame, keepalive },
) {
  const response = await fetch(endpoint + "beta/runs/" + path, {
    method: input ? "POST" : "GET",
    headers: {
      "X-Studio": binding,
      "X-Viewer-Tab": tab,
      ...(input ? { "Content-Type": "application/json" } : {}),
    },
    body: input ? JSON.stringify(input) : undefined,
    cache: "no-store",
    redirect: "error",
    signal,
    keepalive,
  });
  if (!response.ok) {
    const error = Error(
      [401, 403, 404, 410].includes(response.status)
        ? "This run is unavailable, expired, or its access was removed."
        : response.status === 409
          ? "The profile is busy or control has changed. Check its status and try again."
          : "The viewer lost its connection. Try again shortly.",
    );
    error.status = response.status;
    throw error;
  }
  if (frame) {
    if (response.headers.get("Content-Type")?.split(";")[0] !== "image/jpeg")
      throw Error("The snapshot could not be displayed.");
    return response.blob();
  }
  if (!input) return response.json();
}

// The person's own provider account. The key only ever travels in a PUT body.
export async function connectionRequest(method = "GET", key) {
  const response = await fetch(
    endpoint + "connections" + (method === "GET" ? "" : "/namespace"),
    {
      method,
      cache: "no-store",
      redirect: "error",
      headers: { "X-Studio": binding, "Content-Type": "application/json" },
      body: key === undefined ? undefined : JSON.stringify({ key }),
    },
  );
  if ([401, 403].includes(response.status)) location.replace("/");
  const data = await response.json().catch(() => ({}));
  if (!response.ok)
    throw Object.assign(Error("Connection request failed"), {
      code: data.error,
    });
  return data;
}

// Apps linked to this account.
export async function linkRequest(path = "", method = "GET", body) {
  const response = await fetch(endpoint + "links" + path, {
    method,
    cache: "no-store",
    redirect: "error",
    headers: { "X-Studio": binding, "Content-Type": "application/json" },
    body: body && JSON.stringify(body),
  });
  // Reloading signs in again and keeps the code in the address.
  if ([401, 403].includes(response.status)) location.reload();
  const data = await response.json().catch(() => ({}));
  if (!response.ok)
    throw Object.assign(Error("Link request failed"), { code: data.error });
  return data;
}

// The person's own spending limits, and the stop button for admins.
export async function policyRequest(body) {
  const response = await fetch(endpoint + "policy", {
    method: body ? "PUT" : "GET",
    cache: "no-store",
    redirect: "error",
    headers: { "X-Studio": binding, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  if ([401, 403].includes(response.status)) location.replace("/");
  if (!response.ok) throw Error("Policy request failed");
  return response.json();
}

// The paid plan. Undefined where billing is switched off. "checkout" and
// "portal" answer the address of a page at Polar.
export async function planRequest(page) {
  const response = await fetch(endpoint + "plan" + (page ? "/" + page : ""), {
    method: page ? "POST" : "GET",
    cache: "no-store",
    redirect: "error",
    headers: { "X-Studio": binding, "Content-Type": "application/json" },
  });
  if (!page && response.status === 404) return;
  if ([401, 403].includes(response.status)) location.replace("/");
  const data = await response.json().catch(() => ({}));
  if (!response.ok)
    throw Object.assign(Error("Plan request failed"), { code: data.error });
  return data;
}
