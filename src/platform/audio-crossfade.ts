export const AUDIO_FADE_SECONDS = 0.03;

/**
 * `latency`: seconds a freshly connected effect stays silent before it answers with sound. The dry path
 * keeps its full level that long and the fade starts after it; fading at once would lower the sound and
 * then let it jump back when the effect's output arrives.
 */
type Stage = { input: AudioNode; output: AudioNode; latency?: number; onDetach?: () => void };
type Scheduler = { set(callback: () => void, delay: number): unknown; clear(handle: unknown): void };
const scheduler: Scheduler = {
  set: (callback, delay) => setTimeout(callback, delay),
  clear: handle => clearTimeout(handle as ReturnType<typeof setTimeout>)
};

/** Only the dry path stays connected while an effect is off. */
export function createAudioCrossfade(ctx: BaseAudioContext, effect: Stage, timers: Scheduler = scheduler) {
  const input = ctx.createGain();
  const output = ctx.createGain();
  const dry = ctx.createGain();
  const wet = ctx.createGain();
  dry.gain.value = 1;
  wet.gain.value = 0;
  input.connect(dry).connect(output);
  wet.connect(output);
  let active = false;
  let connected = false;
  let disposed = false;
  let timer: unknown;
  let start = ctx.currentTime;
  // Audio time from which the connected effect answers with sound.
  let warm = start;
  let from = 0;
  let target = 0;

  const mix = () => from + (target - from) * Math.min(1, Math.max(0, (ctx.currentTime - start) / AUDIO_FADE_SECONDS));
  const cancel = () => { if (timer !== undefined) timers.clear(timer); timer = undefined; };
  const detach = () => {
    if (!connected) return;
    input.disconnect(effect.input);
    effect.output.disconnect(wet);
    connected = false;
    if (effect.onDetach) effect.onDetach();
  };
  const finish = () => {
    cancel();
    from = target;
    for (const [param, value] of [[wet.gain, target], [dry.gain, 1 - target]] as const) {
      param.cancelScheduledValues(ctx.currentTime);
      param.setValueAtTime(value, ctx.currentTime);
    }
    if (!active) detach();
  };
  /**
   * Audio time stands still while the context is not running. A fade to dry settles there at once, so
   * the effect can be let go; a fade to the effect keeps its hold and ramp, which play out when the
   * context runs again. Settling it would start the effect before it answers: a gap after the resume.
   */
  const check = () => {
    timer = undefined;
    if (disposed) return;
    const remaining = start + AUDIO_FADE_SECONDS - ctx.currentTime;
    if (remaining <= 0 || (ctx.state !== 'running' && !active)) finish();
    else if (ctx.state === 'running') timer = timers.set(check, Math.max(1, remaining * 1000));
  };
  const stateChanged = () => { cancel(); check(); };
  ctx.addEventListener('statechange', stateChanged);

  return {
    input,
    output,
    setActive(next: boolean, immediate = false) {
      if (disposed) return;
      if (active === next) {
        if (immediate && connected && !active) finish();
        return;
      }
      const current = mix();
      cancel();
      active = next;
      from = current;
      target = next ? 1 : 0;
      const now = ctx.currentTime;
      if (next && !connected) {
        input.connect(effect.input);
        effect.output.connect(wet);
        connected = true;
        warm = now + (effect.latency ?? 0);
      }
      start = next ? Math.max(now, warm) : now;
      // Before the context has rendered anything, no sound precedes the effect's start-up silence.
      if (immediate || (ctx.state !== 'running' && (!next || !now))) return finish();
      for (const [param, value, end] of [[wet.gain, current, target], [dry.gain, 1 - current, 1 - target]] as const) {
        param.cancelScheduledValues(now);
        param.setValueAtTime(value, now);
        if (start > now) param.setValueAtTime(value, start);
        param.linearRampToValueAtTime(end, start + AUDIO_FADE_SECONDS);
      }
      check();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      cancel();
      ctx.removeEventListener('statechange', stateChanged);
      detach();
      input.disconnect();
      output.disconnect();
      dry.disconnect();
      wet.disconnect();
    }
  };
}
