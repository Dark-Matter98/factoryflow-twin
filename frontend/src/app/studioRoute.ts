export type Navigate = (view: string, windowId?: string, trial?: URLSearchParams) => void;

export function viewLink(view: string, windowId = "", trial?: URLSearchParams) {
  const query = new URLSearchParams(trial);
  if (view === "home") query.delete("view");
  else query.set("view", view);
  if (windowId) query.set("window", windowId);
  else query.delete("window");
  return location.pathname + (query.size ? "?" + query : "");
}

export const floorStudyNames = { queue: "Queue and capacity", repair: "Downtime and repair" };
