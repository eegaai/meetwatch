// Live view across devices: the device running the meeting sends insights and answers
// to your other signed-in devices (e.g. your phone). Uses Supabase Realtime "broadcast":
// messages go straight through and are NOT stored. Captions are never sent.

import { supabase } from "./db.js";

let channel = null;
const handlers = {};

export async function joinLiveChannel(userId, onEvent) {
  Object.assign(handlers, onEvent);
  await supabase.realtime.setAuth(); // use the signed-in session for the private channel
  channel = supabase.channel("live:" + userId, {
    config: { private: true, broadcast: { self: false } },
  });
  for (const event of ["meeting", "insight", "answer", "hello", "catchup"]) {
    channel.on("broadcast", { event }, ({ payload }) => handlers[event]?.(payload));
  }
  // Once connected, ask any device running a meeting to resend what's happened so far
  // (so a phone that opens or refreshes mid-meeting catches up).
  channel.subscribe((status) => {
    if (status === "SUBSCRIBED") sendLive("hello", {});
  });
}

export function sendLive(event, payload) {
  if (!channel) return;
  channel.send({ type: "broadcast", event, payload });
}
