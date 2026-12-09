import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Loop } from '../src/sync/loop.js';

/* The loop that sends briefs rests when it has nothing to do: a round every 10 s for ever would keep the service
   from ever sleeping on Railway. Timers are mocked; settle() lets the promises a round started finish. */
const settle = () => new Promise<void>(r => setImmediate(r));

/** a step that gives these answers in turn (true: more to do; an Error: the round fails), then false */
function steps(...answers: (boolean | Error)[]) {
  const s = { calls: 0, step: async () => { const a = answers[s.calls++] ?? false; if (a instanceof Error) throw a; return a; } };
  return s;
}

test('the loop does nothing until it is woken', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const s = steps(true);
  new Loop(s.step, 10_000, () => {});
  t.mock.timers.tick(3_600_000); await settle();
  assert.equal(s.calls, 0);
});

test('woken, it goes round while there is more, then rests until the next wake', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const s = steps(true, true, false);
  const loop = new Loop(s.step, 10_000, () => {});
  loop.wake(); loop.wake(); loop.wake();
  t.mock.timers.tick(9_999); await settle();
  assert.equal(s.calls, 0, 'not before the pause');
  t.mock.timers.tick(1); await settle();
  assert.equal(s.calls, 1, 'three wakes, one round');
  t.mock.timers.tick(10_000); await settle();
  t.mock.timers.tick(10_000); await settle();
  assert.equal(s.calls, 3, 'the round that found nothing more is the last');
  t.mock.timers.tick(3_600_000); await settle();
  assert.equal(s.calls, 3, 'then nothing at all');
  loop.wake();
  t.mock.timers.tick(10_000); await settle();
  assert.equal(s.calls, 4, 'until the next wake');
});

test('work that comes while a round is going gets a round after it', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let calls = 0;
  let release = () => {};
  const loop = new Loop(async () => { if (++calls === 1) await new Promise<void>(r => { release = r; }); return false; }, 10_000, () => {});
  loop.wake();
  t.mock.timers.tick(10_000); await settle();
  assert.equal(calls, 1);
  loop.wake(); // the round going may have read the outbox before this was put in it
  release(); await settle();
  t.mock.timers.tick(10_000); await settle();
  assert.equal(calls, 2);
  t.mock.timers.tick(3_600_000); await settle();
  assert.equal(calls, 2);
});

test('a round that fails is tried again', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const s = steps(new Error('database away'), false);
  const errors: unknown[] = [];
  const loop = new Loop(s.step, 10_000, e => errors.push(e));
  loop.wake();
  t.mock.timers.tick(10_000); await settle();
  t.mock.timers.tick(10_000); await settle();
  assert.equal(s.calls, 2);
  assert.equal(errors.length, 1);
  t.mock.timers.tick(3_600_000); await settle();
  assert.equal(s.calls, 2);
});

test('a stopped loop stays stopped, also when a round is going', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const s = steps(true, true);
  const loop = new Loop(s.step, 10_000, () => {});
  loop.wake(); loop.stop(); loop.wake();
  t.mock.timers.tick(3_600_000); await settle();
  assert.equal(s.calls, 0);

  let calls = 0;
  let release = () => {};
  const going = new Loop(async () => { calls++; await new Promise<void>(r => { release = r; }); return true; }, 10_000, () => {});
  going.wake();
  t.mock.timers.tick(10_000); await settle();
  going.stop();
  release(); await settle();
  t.mock.timers.tick(3_600_000); await settle();
  assert.equal(calls, 1);
});
