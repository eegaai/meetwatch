// Notices a meeting that someone forgot to end, so captions (and their cost) don't run on.
// Nobody has spoken for a while: ask, then pause. Still talking (it could be a TV): ask every hour,
// and only pause after several questions in a row go unanswered.

const MIN = 60_000;
export const QUIET_ASK = 5 * MIN;
export const ANSWER_TIME = 5 * MIN;
export const CHECK_EVERY = 60 * MIN;
export const CHECKS_BEFORE_PAUSE = 3;

// on(what) gets "quiet" or "hour" (ask), "last" (final question), "quiet-pause" or "hour-pause", or null (question gone).
export function createOverWatch(on, now) {
  let spokeAt = now, checkedAt = now, last = now;
  let asking = null, askedAt = 0, unanswered = 0;
  const ask = (what, time) => {
    asking = what;
    askedAt = time;
    on(what);
  };
  return {
    // Words were heard. This answers "is the meeting over?", but not the hourly question.
    speech(time) {
      spokeAt = time;
      if (asking === "quiet") on((asking = null));
    },
    // Someone pressed "Keep listening".
    keep(time) {
      spokeAt = checkedAt = time;
      unanswered = 0;
      on((asking = null));
    },
    // Called all the time while listening. Without a connection there are no words, so silence isn't counted.
    tick(time, connected) {
      if (!connected) {
        spokeAt += time - last;
        askedAt += time - last;
      }
      last = time;
      if (asking === "quiet" || asking === "last") {
        if (time - askedAt >= ANSWER_TIME) on(asking === "quiet" ? "quiet-pause" : "hour-pause");
      } else if (time - spokeAt >= QUIET_ASK) ask("quiet", time);
      else if (time - checkedAt >= CHECK_EVERY) {
        checkedAt = time;
        ask(++unanswered >= CHECKS_BEFORE_PAUSE ? "last" : "hour", time);
      }
    },
  };
}
