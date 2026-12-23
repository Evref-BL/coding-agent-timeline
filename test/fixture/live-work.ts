// What the agents of the made-up machine (live.ts) do: scenes of some of
// them at work, and work that goes on for as long as it is asked to.
import { LiveMachine, QUERY } from "./live.ts";
import type { LiveAgent } from "./live.ts";

const PROJECTS = ["shop", "warehouse", "price-api", "reports", "website", "lab"];
const DATABASES = ["orders", "prices", "stock", "accounts", "archive"];
const PROMPTS = [
  "Round the totals to the cent",
  "Find why the invoice misses its last line",
  "Move the price list to the new table",
  "Add a page for the quarter's returns",
  "Make the import faster",
  "Write tests for the discount rules",
  "Rename the stock columns",
  "Upgrade the date library",
  "Explain the failing build",
  "Draw the sales of each week",
];
const WORDS = [
  "The totals are summed in two places; I am reading both.",
  "The test fails before the change too, so the data is wrong.",
  "I will write the migration first, then the test.",
  "Two calls round the price, and they disagree.",
  "The import reads each row twice. One read is enough.",
];
const TASKS = ["Find where totals are summed", "Check the old migrations", "Read the export's tests"];
const FILES = ["src/cart.ts", "src/checkout.ts", "src/prices.ts", "test/cart.test.ts", "README.md"];
const COMMANDS = ["npm test", "npm run lint", "git status", "npm run build", "rg roundPrice src"];
const QUERIES = ["select count(*) from orders", "select sku, price from prices", "select max(day) from stock"];

/** A random number from 0 to 1, the same ones for the same seed. */
export function seeded(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Worker {
  agent: LiveAgent;
  codex: boolean;
  /** Its place among the workers, which gives it its project's database. */
  n: number;
  open: { id: string; database: string | null; tool: string } | null;
  sub: { agent: LiveAgent; call: string; left: number } | null;
  left: number;
  calls: number;
  resting: boolean;
}

/** One thing that was written: which agent, which call, and when, in
 * milliseconds since 1970. */
export interface Written {
  t: number;
  what: "prompt" | "start" | "words" | "call" | "answer" | "end";
  agent: string;
  /** The call's reference, or the words. */
  id: string;
  ok?: boolean;
}

/** Agents at work together, each doing one thing after another. */
export class Work {
  readonly machine: LiveMachine;
  readonly workers: Worker[] = [];
  readonly written: Written[] = [];
  private readonly random: () => number;
  private n = 0;
  /** What a call that succeeds answers. */
  private readonly said: string;

  constructor(machine: LiveMachine, sessions: number, { seed = 7, answer = "ok" } = {}) {
    this.machine = machine;
    this.said = answer;
    this.random = seeded(seed);
    for (const name of DATABASES.slice(0, Math.min(DATABASES.length, 1 + Math.ceil(sessions / 4))))
      machine.database(name);
    for (let i = 0; i < sessions; i++) this.start(i);
  }

  private pick = <T>(from: readonly T[]): T => from[Math.floor(this.random() * from.length)];

  private note(what: Written["what"], agent: LiveAgent, id: string, ok?: boolean): void {
    this.written.push({ t: this.machine.clock(), what, agent: agent.id, id, ...(ok !== undefined && { ok }) });
  }

  private start(i: number): void {
    const project = PROJECTS[Math.floor(i / 4) % PROJECTS.length],
      codex = i % 3 === 2;
    const agent = codex ? this.machine.codex(project) : this.machine.claude(project);
    const w: Worker = { agent, codex, n: i, open: null, sub: null, left: 0, calls: 0, resting: true };
    this.workers.push(w);
    this.prompt(w);
  }

  /** Words told from those before them, once `numbered`. */
  numbered = false;
  private words = (words: string) => (this.numbered ? `${words.replace(/\.$/, "")} (${++this.n}).` : words);

  prompt(w: Worker, words = this.words(PROMPTS[(w.n + w.calls) % PROMPTS.length])): void {
    w.agent.prompt(words);
    w.resting = false;
    w.left = 6 + Math.floor(this.random() * 20);
    this.note("prompt", w.agent, words);
  }

  /** One call of an agent, on a database where `on` names one. */
  call(w: Worker, agent = w.agent, on: string | null = null): { id: string; database: string | null; tool: string } {
    const id = `call_${++this.n}`;
    let [tool, input]: [string, unknown] = ["", null];
    if (on) {
      [tool, input] = [QUERY, { sql: this.pick(QUERIES), database: on }];
      this.machine.asked(on, agent, id, "query");
    } else if (w.codex) [tool, input] = ["exec_command", { cmd: this.pick(COMMANDS) }];
    else
      [tool, input] = this.pick([
        ["Bash", { command: this.pick(COMMANDS) }],
        ["Read", { file_path: this.pick(FILES) }],
        ["Edit", { file_path: this.pick(FILES), old_string: "a", new_string: "b" }],
        ["Grep", { pattern: "round" }],
      ]);
    agent.call(id, tool, input);
    w.calls++;
    this.note("call", agent, `${agent.id}/${id}`);
    return { id, database: on, tool };
  }

  answer(agent: LiveAgent, open: { id: string; database: string | null }, failed = false): void {
    if (open.database) this.machine.answered(open.database, open.id, !failed);
    agent.answer(open.id, failed ? "Error: 2 of 48 tests failed" : this.said, failed);
    this.note("answer", agent, `${agent.id}/${open.id}`, !failed);
  }

  /** The database a worker's project uses. */
  databaseOf(w: Worker): string {
    const running = Math.min(DATABASES.length, 1 + Math.ceil(this.workers.length / 4));
    return DATABASES[Math.floor(w.n / 4) % running];
  }

  /** The next thing a worker does. */
  step(w: Worker): void {
    const { agent } = w;
    if (w.resting) return this.prompt(w);
    if (w.sub) {
      const { sub } = w;
      if (w.open) {
        this.answer(sub.agent, w.open);
        w.open = null;
      } else if (sub.left-- > 0) w.open = this.call(w, sub.agent);
      else {
        const words = "Both are in src/cart.ts.";
        sub.agent.done(words);
        this.note("end", sub.agent, words);
        agent.ended(sub.call, sub.agent, words);
        // Codex answers the call as it starts the subagent.
        if (!w.codex) this.note("answer", agent, `${agent.id}/${sub.call}`, true);
        w.sub = null;
      }
      return;
    }
    if (w.open) {
      this.answer(agent, w.open, this.random() < 0.12);
      w.open = null;
      return;
    }
    const r = this.random();
    if (w.left-- <= 0) {
      const words = this.words("Done: the totals are right, and the tests pass.");
      agent.done(words);
      w.resting = true;
      this.note("end", agent, words);
    } else if (r < 0.2) {
      const words = this.words(this.pick(WORDS));
      agent.say(words);
      this.note("words", agent, words);
    } else if (r < 0.28) this.delegate(w);
    else w.open = this.call(w, agent, r < 0.55 ? this.databaseOf(w) : null);
  }

  /** Starts a subagent with a task. */
  delegate(w: Worker, task = this.pick(TASKS)): LiveAgent {
    const id = `call_${++this.n}`;
    const sub = w.agent.subagent(id, task, `${task}, and answer with the file and the line.`);
    this.note("call", w.agent, `${w.agent.id}/${id}`);
    if (w.codex) this.note("answer", w.agent, `${w.agent.id}/${id}`, true);
    this.note("start", sub, sub.id);
    w.sub = { agent: sub, call: id, left: 3 + Math.floor(this.random() * 5) };
    return sub;
  }

  /** The next thing one of them does; not one that spoke just now, for no
   * model says two things in a second. */
  next(): void {
    const at = this.machine.clock();
    const spoke = new Set(
      this.written.slice(-50).flatMap((w) => (at - w.t < 1500 && /prompt|words|end/.test(w.what) ? w.agent : [])),
    );
    const free = this.workers.filter((w) => !spoke.has(w.agent.id));
    if (free.length) this.step(this.pick(free));
  }
}

/** A scene: `sessions` of them that have worked for a few minutes until
 * `now`, in milliseconds since 1970; some have ended, and one asks. Leaves
 * the machine's clock at `now`. */
export function scene(machine: LiveMachine, sessions: number, now: number): Work {
  let t = now - 5 * 60_000;
  machine.clock = () => t;
  const work = new Work(machine, sessions);
  const steps = 14 * sessions;
  for (let i = 0; i < steps; i++) {
    t += (4.9 * 60_000) / steps;
    // One that was done rests: these are the quiet ones.
    const w = work.workers[i % sessions];
    if (w.resting) continue;
    // Of many, some are done halfway.
    if (w.n % 5 === 4 && i > steps / 2 && !w.sub && !w.open) w.left = 0;
    work.step(w);
  }
  // Another waits for the person.
  for (const w of work.workers) {
    t = now - 4000 - 700 * w.n;
    if (w.resting) continue;
    if (w.n % 7 === 1 && !w.sub && !w.codex) {
      if (w.open) work.answer(w.agent, w.open);
      w.open = null;
      w.agent.call(`ask_${w.n}`, "AskUserQuestion", { questions: [{ question: "Round up, or to the nearest cent?" }] });
    } else if (!w.open && !w.sub) w.open = work.call(w, w.agent, w.n % 2 ? work.databaseOf(w) : null);
  }
  t = now;
  return work;
}
