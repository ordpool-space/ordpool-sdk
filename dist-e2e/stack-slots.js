"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.CAP_LOCK_WAIT_MS = exports.defaultSlotIo = exports.PORT_PROBE_MS = exports.RECORD_GRACE_MS = exports.SLOT_HEARTBEAT_MS = exports.SLOT_POLL_MS = exports.DEFAULT_SLOT_WAIT_MS = exports.DEFAULT_MAX_STACKS = exports.SLOT_WAIT_ENV = exports.SLOT_DIR_ENV = exports.MAX_STACKS_ENV = void 0;
exports.slotRoot = slotRoot;
exports.maxStacks = maxStacks;
exports.slotWaitMs = slotWaitMs;
exports.slotStatus = slotStatus;
exports.listSlots = listSlots;
exports.reclaimIfStale = reclaimIfStale;
exports.reclaimStaleSlots = reclaimStaleSlots;
exports.tryAcquireSlot = tryAcquireSlot;
exports.describeHolders = describeHolders;
exports.describeBlocked = describeBlocked;
exports.describeNotAcquired = describeNotAcquired;
exports.formatAge = formatAge;
exports.acquireSlot = acquireSlot;
exports.releaseSlot = releaseSlot;
exports.teardownRefusal = teardownRefusal;
exports.composeDown = composeDown;
exports.runInSlot = runInSlot;
/**
 * Machine-wide slots for regtest stacks: at most `ORDPOOL_E2E_MAX_STACKS`
 * stacks run on one machine at a time, whichever session, repo or process
 * starts them.
 *
 * A slot is a directory `<root>/slot-<N>` (root: `ORDPOOL_E2E_SLOT_DIR`, default
 * `~/.ordpool-e2e/slots`) holding `owner.json` (owner PID, start time, prefix,
 * ports). Slot N gives the stack its ports and prefix (`stack-ports.ts`).
 *
 * `ORDPOOL_E2E_MAX_STACKS` caps how many slots are held, not which numbers:
 * any number the port layout supports may be taken, the lowest whose ports
 * nothing outside the slots serves yet. Counting the held slots and creating
 * the next one happen under one machine-wide lock (`<root>/.cap-lock`), so two
 * racing acquirers never take more than the cap between them.
 *
 * A slot is held while its owner process lives OR its compose projects have a
 * running container. The second condition is what keeps a stack's ports
 * reserved after the bootstrap that started it has exited, and frees the slot
 * once the stack is torn down. Only a slot that meets neither is stale, and
 * the next acquirer reclaims it.
 *
 * The CLI is `scripts/e2e-slots.mjs`; the bootstrap scripts reach it through
 * `e2e/stack-slot.sh`.
 */
const node_child_process_1 = require("node:child_process");
const fs = __importStar(require("node:fs"));
const net = __importStar(require("node:net"));
const os = __importStar(require("node:os"));
const path = __importStar(require("node:path"));
const stack_ports_1 = require("./stack-ports");
/** Sets how many stacks may run on this machine at once. */
exports.MAX_STACKS_ENV = 'ORDPOOL_E2E_MAX_STACKS';
/** Overrides the slot directory. */
exports.SLOT_DIR_ENV = 'ORDPOOL_E2E_SLOT_DIR';
/** Overrides how long `acquireSlot` waits for a free slot, in milliseconds. */
exports.SLOT_WAIT_ENV = 'ORDPOOL_E2E_SLOT_WAIT_MS';
/**
 * The default for `ORDPOOL_E2E_MAX_STACKS`: one stack per machine.
 *
 * Measured on 2026-10-12 on the Mac mini (32 GiB, colima VM 4 GiB / 4 CPUs,
 * 3904 MiB visible to the guest), one stack from `docker-compose.regtest.yml`
 * with every profile, images already built. Containers: `docker stats
 * --no-stream`, idle = 60 s after every service answered, load = sampled
 * every 2 s through a chain lane (core-flows-roundtrip,
 * inscribe-ord-indexing-roundtrip, funding-safety-classify: 10 tests, 123 s):
 *
 * | MiB | bitcoind | electrs | cat21-ord | ord-stock | ordpool-backend | stack |
 * |---|---|---|---|---|---|---|
 * | idle | 46.9 | 6.0 | 15.7 | 21.8 | 159.7 | 250.1 |
 * | load, peak | 50.8 | 7.3 | 19.4 | 35.9 | 160.2 | 254.1 |
 *
 * Inside the VM before the stack (`free -m`): 1637 MiB used, 2266 MiB
 * available; with the stack idle 1855 used. Host side of a wallet lane (RSS
 * summed over each process tree, shared pages counted per process): a headed
 * Chromium with a wallet extension on the harness page, 1055 MiB in 8
 * processes; the harness server 50 MiB; the Playwright driver 163 to 189 MiB.
 * The host at the same time: 19.9 GiB RSS summed over all processes, swap
 * 9.6 of 11.3 GiB in use, with no lane running.
 *
 * Derivation: the VM is not the limit while a stack runs: two stacks (2 x 254
 * MiB on top of 1637) take 2145 of 3904 MiB. The host is: it already swaps
 * with no lane running, and each lane adds about 1.3 GiB of browser, harness
 * and driver, all of which goes to swap; the 1.7 GiB of swap left covers one
 * such lane, not two. Hence 1. Not measured: building the Rust images
 * (electrs, cat21-ord) inside the VM, which a slot needs on its first stack.
 * A machine with more room sets `ORDPOOL_E2E_MAX_STACKS`.
 */
exports.DEFAULT_MAX_STACKS = 1;
/**
 * The default bound of the wait for a slot: 40 minutes, the job cap of the
 * longest lane that holds a stack (`timeout-minutes: 40` of the wallet matrix
 * in `.github/workflows/e2e-playwright.yml`, which covers a cold xverse shard).
 * A slot that stays held longer than the longest lane may run is not a queue
 * any more; it is a stack nobody tore down, and waiting longer cannot help.
 */
exports.DEFAULT_SLOT_WAIT_MS = 40 * 60_000;
/** How often a waiting acquirer looks again. */
exports.SLOT_POLL_MS = 5_000;
/** How often a waiting acquirer repeats who holds the slots when nothing changed. */
exports.SLOT_HEARTBEAT_MS = 60_000;
/**
 * How long a slot directory may exist without `owner.json` before it counts as
 * abandoned. An acquirer writes the record right after one port probe of its
 * slot (every probe a loopback connect, answered at once); a directory still
 * without a record after a minute was left by an acquirer that died between
 * the two steps.
 */
exports.RECORD_GRACE_MS = 60_000;
/**
 * Bound of one port probe. A loopback connect is refused or accepted at once;
 * a probe that hangs counts as a port in use.
 */
exports.PORT_PROBE_MS = 1_000;
/** The slot directory: `ORDPOOL_E2E_SLOT_DIR`, else `~/.ordpool-e2e/slots`. */
function slotRoot(env = process.env) {
    return env[exports.SLOT_DIR_ENV] || path.join(os.homedir(), '.ordpool-e2e', 'slots');
}
/** `ORDPOOL_E2E_MAX_STACKS`, else {@link DEFAULT_MAX_STACKS}. Throws on a value the port layout cannot serve. */
function maxStacks(env = process.env) {
    const raw = env[exports.MAX_STACKS_ENV];
    if (raw === undefined || raw === '')
        return exports.DEFAULT_MAX_STACKS;
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 1 || n > stack_ports_1.MAX_SLOTS_SUPPORTED) {
        throw new Error(`${exports.MAX_STACKS_ENV}=${raw} must be an integer from 1 to ${stack_ports_1.MAX_SLOTS_SUPPORTED}`);
    }
    return n;
}
/** `ORDPOOL_E2E_SLOT_WAIT_MS`, else {@link DEFAULT_SLOT_WAIT_MS}. */
function slotWaitMs(env = process.env) {
    const raw = env[exports.SLOT_WAIT_ENV];
    if (raw === undefined || raw === '')
        return exports.DEFAULT_SLOT_WAIT_MS;
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 0)
        throw new Error(`${exports.SLOT_WAIT_ENV}=${raw} must be a non-negative integer`);
    return n;
}
function slotDir(root, slot) {
    return path.join(root, `slot-${slot}`);
}
function recordPath(root, slot) {
    return path.join(slotDir(root, slot), 'owner.json');
}
function readRecord(root, slot) {
    try {
        return JSON.parse(fs.readFileSync(recordPath(root, slot), 'utf8'));
    }
    catch (err) {
        if (err.code === 'ENOENT')
            return null;
        throw err;
    }
}
/** The real side effects: `kill -0`, `ps`, `docker ps`, a loopback connect. */
exports.defaultSlotIo = {
    isOwnerAlive(pid, startedAt) {
        try {
            process.kill(pid, 0);
        }
        catch (err) {
            if (err.code !== 'EPERM')
                return false;
        }
        if (startedAt === null)
            return true;
        const now = exports.defaultSlotIo.processStartTime(pid);
        // A different start time means the PID was reused by another process.
        return now === null || now === startedAt;
    },
    processStartTime(pid) {
        try {
            const out = (0, node_child_process_1.execFileSync)('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
            return out === '' ? null : out;
        }
        catch {
            return null;
        }
    },
    runningProjects() {
        const out = (0, node_child_process_1.execFileSync)('docker', ['ps', '--format', '{{.Label "com.docker.compose.project"}}'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
        return new Set(out.split('\n').map((l) => l.trim()).filter((l) => l !== ''));
    },
    portInUse(port) {
        return new Promise((resolve) => {
            const socket = net.connect({ host: '127.0.0.1', port });
            const done = (inUse) => {
                socket.destroy();
                resolve(inUse);
            };
            socket.setTimeout(exports.PORT_PROBE_MS, () => done(true));
            socket.once('connect', () => done(true));
            socket.once('error', (err) => done(err.code !== 'ECONNREFUSED'));
        });
    },
    now: () => Date.now(),
};
/** Whether slot `slot`'s directory is held, stale, or absent (`null`). */
function slotStatus(root, slot, io = exports.defaultSlotIo) {
    let dirMtime;
    try {
        dirMtime = fs.statSync(slotDir(root, slot)).mtimeMs;
    }
    catch (err) {
        if (err.code === 'ENOENT')
            return null;
        throw err;
    }
    const record = readRecord(root, slot);
    if (record === null) {
        const ageMs = io.now() - dirMtime;
        return ageMs > exports.RECORD_GRACE_MS
            ? { slot, record, state: 'stale', reason: 'no owner record, left by an acquirer that died', ageMs }
            : { slot, record, state: 'held', reason: 'being acquired', ageMs };
    }
    const ageMs = io.now() - Date.parse(record.acquiredAt);
    if (io.isOwnerAlive(record.ownerPid, record.ownerStartedAt)) {
        return { slot, record, state: 'held', reason: `owner pid ${record.ownerPid} runs`, ageMs };
    }
    let running;
    try {
        running = io.runningProjects();
    }
    catch (err) {
        return { slot, record, state: 'held', reason: `owner pid ${record.ownerPid} is gone, and docker does not answer, so its containers cannot be ruled out: ${err.message.split('\n')[0]}`, ageMs };
    }
    const live = record.projects.filter((p) => running.has(p));
    if (live.length > 0) {
        return { slot, record, state: 'held', reason: `owner pid ${record.ownerPid} is gone, compose project ${live.join(', ')} still runs`, ageMs };
    }
    return { slot, record, state: 'stale', reason: `owner pid ${record.ownerPid} is gone and no container of ${record.projects.join(', ')} runs`, ageMs };
}
/** Every slot directory under `root`, lowest slot first. */
function listSlots(root, io = exports.defaultSlotIo) {
    let names;
    try {
        names = fs.readdirSync(root);
    }
    catch (err) {
        if (err.code === 'ENOENT')
            return [];
        throw err;
    }
    const slots = names
        .map((n) => /^slot-(\d+)$/.exec(n))
        .filter((m) => m !== null)
        .map((m) => Number(m[1]))
        .sort((a, b) => a - b);
    return slots.map((s) => slotStatus(root, s, io)).filter((s) => s !== null);
}
/** Moves slot `slot`'s directory away, then deletes it. */
function removeSlotDir(root, slot) {
    const tomb = path.join(root, `.removed-slot-${slot}-${process.pid}-${Date.now()}`);
    try {
        fs.renameSync(slotDir(root, slot), tomb);
    }
    catch (err) {
        if (err.code === 'ENOENT')
            return;
        throw err;
    }
    fs.rmSync(tomb, { recursive: true, force: true });
}
/**
 * Removes slot `slot` when it is stale, and says whether it did. The check and
 * the removal run under one machine-wide lock (`<root>/.reclaim-lock`, taken by
 * `mkdir`): two acquirers that both saw the slot stale would otherwise race,
 * and the later one could delete the slot the earlier one had just taken. Under
 * the lock the later one sees the fresh slot as held. A lock left by a process
 * that died is removed, and the slot is looked at again on the next pass.
 */
function reclaimIfStale(root, slot, io = exports.defaultSlotIo) {
    const lock = path.join(root, '.reclaim-lock');
    try {
        fs.mkdirSync(lock);
    }
    catch (err) {
        if (err.code !== 'EEXIST')
            throw err;
        let abandoned;
        try {
            abandoned = !io.isOwnerAlive(Number(fs.readFileSync(path.join(lock, 'pid'), 'utf8')), null);
        }
        catch {
            // No pid written yet: abandoned only when its taker died before writing one.
            try {
                abandoned = io.now() - fs.statSync(lock).mtimeMs > exports.RECORD_GRACE_MS;
            }
            catch {
                abandoned = false;
            }
        }
        if (abandoned)
            fs.rmSync(lock, { recursive: true, force: true });
        return false;
    }
    try {
        fs.writeFileSync(path.join(lock, 'pid'), String(process.pid));
        const status = slotStatus(root, slot, io);
        if (status === null || status.state !== 'stale')
            return false;
        removeSlotDir(root, slot);
        return true;
    }
    finally {
        fs.rmSync(lock, { recursive: true, force: true });
    }
}
/** Removes every stale slot under `root` and returns their numbers. */
function reclaimStaleSlots(root, io = exports.defaultSlotIo) {
    const out = [];
    for (const s of listSlots(root, io)) {
        if (s.state === 'stale' && reclaimIfStale(root, s.slot, io))
            out.push(s.slot);
    }
    return out;
}
/**
 * How long `tryAcquireSlot` waits for the cap lock. The holder counts the
 * slots, probes the ports of the free slot numbers it walks (one slot's ports
 * in parallel, each probe bounded by {@link PORT_PROBE_MS}) and writes one
 * record, so it holds the lock for milliseconds in the usual case and for one
 * probe bound per blocked slot number at worst.
 */
exports.CAP_LOCK_WAIT_MS = 60_000;
/** How often a process waiting for the cap lock looks again. */
const CAP_LOCK_POLL_MS = 10;
/**
 * Runs `fn` under the machine-wide cap lock `<root>/.cap-lock`: a file put in
 * place by `link` (atomic, fails when the name exists) that names its holder's
 * pid from the first instant. Counting the held slots and taking one is a
 * single step only under this lock; without it two acquirers could both count
 * `max - 1` held and both take a slot.
 *
 * A lock whose holder is gone is moved away and checked: when the moved file
 * names another pid than the one judged gone, a live acquirer took the lock in
 * between, and the file goes back unless a newer lock already exists.
 */
async function withCapLock(root, io, fn) {
    const lock = path.join(root, '.cap-lock');
    const mine = `${lock}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(mine, String(process.pid));
    const deadline = Date.now() + exports.CAP_LOCK_WAIT_MS;
    try {
        for (;;) {
            try {
                fs.linkSync(mine, lock);
                break;
            }
            catch (err) {
                if (err.code !== 'EEXIST')
                    throw err;
            }
            const holder = readLockPid(lock);
            if (holder === 'absent')
                continue;
            const abandoned = holder === null
                ? lockAgeMs(lock, io) > exports.RECORD_GRACE_MS
                : !io.isOwnerAlive(holder, null);
            if (abandoned) {
                clearAbandonedLock(lock, holder);
                continue;
            }
            if (Date.now() > deadline) {
                throw new Error(`the slot cap lock ${lock} stayed held by pid ${holder ?? '(unknown)'} for ${formatAge(exports.CAP_LOCK_WAIT_MS)}`);
            }
            await new Promise((r) => setTimeout(r, CAP_LOCK_POLL_MS));
        }
    }
    finally {
        fs.rmSync(mine, { force: true });
    }
    try {
        return await fn();
    }
    finally {
        fs.rmSync(lock, { force: true });
    }
}
/** The pid a lock file names, null when it names none, `'absent'` when the file is gone. */
function readLockPid(lock) {
    let raw;
    try {
        raw = fs.readFileSync(lock, 'utf8');
    }
    catch (err) {
        if (err.code === 'ENOENT')
            return 'absent';
        throw err;
    }
    const pid = Number(raw.trim());
    return Number.isInteger(pid) && pid > 0 ? pid : null;
}
function lockAgeMs(lock, io) {
    try {
        return io.now() - fs.statSync(lock).mtimeMs;
    }
    catch {
        return 0;
    }
}
/** Moves an abandoned lock away; puts it back when it turns out to be a live acquirer's. */
function clearAbandonedLock(lock, judgedPid) {
    const tomb = `${lock}.removed-${process.pid}-${Date.now()}`;
    try {
        fs.renameSync(lock, tomb);
    }
    catch (err) {
        if (err.code === 'ENOENT')
            return;
        throw err;
    }
    if (readLockPid(tomb) !== judgedPid) {
        try {
            fs.linkSync(tomb, lock);
        }
        catch (err) {
            if (err.code !== 'EEXIST')
                throw err;
        }
    }
    fs.rmSync(tomb, { force: true });
}
/** The first port of slot `slot` that a stack of `kind` opens and that already accepts connections, else null. */
async function firstBusyPort(slot, kind, io) {
    const ports = (0, stack_ports_1.slotPorts)(slot);
    const wanted = (0, stack_ports_1.stackServices)(kind).map((s) => ports[s]);
    const busy = await Promise.all(wanted.map((p) => io.portInUse(p)));
    const i = busy.indexOf(true);
    return i === -1 ? null : wanted[i];
}
/**
 * One pass, under the cap lock: reclaims the stale slots, counts the held
 * ones, and while fewer than `max` are held takes the lowest free slot number
 * whose ports (those a stack of `kind` opens, `stackServices`) nothing serves
 * yet. Every slot number the port layout supports
 * (`0..MAX_SLOTS_SUPPORTED-1`) is a candidate: `max` caps how many stacks run,
 * not which numbers they get, so a port held outside the slots (another
 * project's MariaDB on 3306) moves the stack to the next number instead of
 * stopping it. The numbers passed over that way come back as `skipped`.
 * With `slot` set that number is the only candidate.
 */
async function tryAcquireSlot(opts, io = exports.defaultSlotIo) {
    fs.mkdirSync(opts.root, { recursive: true });
    return withCapLock(opts.root, io, async () => {
        for (const s of listSlots(opts.root, io)) {
            if (s.state === 'stale')
                reclaimIfStale(opts.root, s.slot, io);
        }
        const present = listSlots(opts.root, io);
        const holders = present.filter((s) => s.state === 'held');
        const taken = new Set(present.map((s) => s.slot));
        if (opts.slot !== undefined && taken.has(opts.slot))
            return { record: null, reason: 'taken', holders, blocked: [] };
        if (holders.length >= opts.max)
            return { record: null, reason: 'cap', holders, blocked: [] };
        const kind = opts.kind ?? 'regtest';
        const blocked = [];
        const candidates = opts.slot === undefined ? Array.from({ length: stack_ports_1.MAX_SLOTS_SUPPORTED }, (_, n) => n) : [opts.slot];
        for (const slot of candidates) {
            if (taken.has(slot))
                continue;
            const busy = await firstBusyPort(slot, kind, io);
            if (busy !== null) {
                blocked.push({ slot, port: busy });
                continue;
            }
            if (!mkdirSlot(opts.root, slot))
                continue;
            const prefix = (0, stack_ports_1.slotPrefix)(slot);
            const record = {
                slot,
                ownerPid: opts.ownerPid,
                ownerStartedAt: io.processStartTime(opts.ownerPid),
                acquiredAt: new Date(io.now()).toISOString(),
                prefix,
                kind,
                projects: (0, stack_ports_1.stackProjects)(prefix),
                ports: (0, stack_ports_1.slotPorts)(slot),
                label: opts.label ?? '',
            };
            const tmp = `${recordPath(opts.root, slot)}.${process.pid}.tmp`;
            fs.writeFileSync(tmp, `${JSON.stringify(record, null, 2)}\n`);
            fs.renameSync(tmp, recordPath(opts.root, slot));
            return { record, skipped: blocked };
        }
        return { record: null, reason: 'blocked', holders, blocked };
    });
}
function mkdirSlot(root, slot) {
    try {
        fs.mkdirSync(slotDir(root, slot));
        return true;
    }
    catch (err) {
        if (err.code === 'EEXIST')
            return false;
        throw err;
    }
}
/** One line per holder: slot, prefix, owner, age, why it is held. */
function describeHolders(holders, blocked = []) {
    const lines = holders.map((h) => {
        const who = h.record ? `${h.record.prefix} pid ${h.record.ownerPid}${h.record.label ? ` (${h.record.label})` : ''}` : '(no record yet)';
        return `  slot ${h.slot}: ${who}, ${formatAge(h.ageMs)} old, ${h.state}: ${h.reason}`;
    });
    for (const b of blocked)
        lines.push(`  ${describeBlocked(b)}`);
    return lines;
}
/** `slot 0: port 3306 in use by a non-slot process (lsof ...)`: why a free slot number was passed over. */
function describeBlocked(b) {
    return `slot ${b.slot}: port ${b.port} in use by a non-slot process (lsof -nP -iTCP:${b.port} -sTCP:LISTEN)`;
}
/** Why a pass took no slot, one line. */
function describeNotAcquired(reason, held, max) {
    return reason === 'cap'
        ? `cap reached: ${held} of ${exports.MAX_STACKS_ENV}=${max} slots held`
        : `${held} of ${exports.MAX_STACKS_ENV}=${max} slots held, but every free slot number has a port in use by a non-slot process`;
}
/** `1h02m`, `3m05s`, `12s`. */
function formatAge(ms) {
    const s = Math.max(0, Math.floor(ms / 1000));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = s % 60;
    if (h > 0)
        return `${h}h${String(m).padStart(2, '0')}m`;
    if (m > 0)
        return `${m}m${String(sec).padStart(2, '0')}s`;
    return `${sec}s`;
}
/**
 * Takes a slot, waiting in line while `max` are held or no free slot number
 * has its ports clear. Prints why it waits (cap reached, or ports in use by a
 * non-slot process) and who holds each slot when the picture changes and again
 * every minute, so a wait is never silent, and gives up after `waitMs` with
 * the holders and the command that lists and reclaims slots. A slot number
 * passed over for a port in use is logged once the slot is taken. Ctrl-C ends
 * the wait at once; nothing is held until this resolves. A caller that asked
 * for one `slot` does not wait: it gets that slot or an error that says who
 * holds it.
 */
async function acquireSlot(opts, wait, io = exports.defaultSlotIo) {
    const sleep = wait.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    const start = io.now();
    let lastPicture = '';
    let lastPrinted = 0;
    for (;;) {
        const res = await tryAcquireSlot(opts, io);
        if (res.record) {
            for (const b of res.skipped)
                wait.log(`skipped ${describeBlocked(b)}`);
            return res.record;
        }
        const lines = describeHolders(res.holders, res.blocked);
        if (opts.slot !== undefined) {
            const reason = { taken: 'it is held', cap: describeNotAcquired('cap', res.holders.length, opts.max), blocked: 'one of its ports is in use' }[res.reason];
            throw new Error([`slot ${opts.slot} was asked for and cannot be had, ${reason}; no other slot was taken:`, ...lines].join('\n'));
        }
        const why = describeNotAcquired(res.reason, res.holders.length, opts.max);
        const picture = [why, ...lines.map((l) => l.replace(/, \S+ old,/, ','))].join('\n');
        const now = io.now();
        const waited = now - start;
        if (waited >= wait.waitMs) {
            throw new Error([
                `no regtest stack slot came free within ${formatAge(wait.waitMs)}, ${why}:`,
                ...lines,
                'A slot held longer than the longest lane runs is a stack nobody tore down.',
                `List them: node scripts/e2e-slots.mjs list (in the ordpool-sdk package). Tear down YOUR OWN: node scripts/e2e-slots.mjs down <slot> --force.`,
            ].join('\n'));
        }
        if (picture !== lastPicture || now - lastPrinted >= exports.SLOT_HEARTBEAT_MS) {
            wait.log(`waiting for a regtest stack slot, ${why} (waited ${formatAge(waited)} of ${formatAge(wait.waitMs)}, Ctrl-C to stop):`);
            for (const l of lines)
                wait.log(l);
            lastPicture = picture;
            lastPrinted = now;
        }
        await sleep(exports.SLOT_POLL_MS);
    }
}
/**
 * Releases slot `slot`. With `ownerPid` it releases only a slot that process
 * holds, and throws otherwise, so a caller cannot drop another session's slot
 * by a wrong number.
 */
function releaseSlot(root, slot, ownerPid) {
    const record = readRecord(root, slot);
    if (ownerPid !== undefined && record !== null && record.ownerPid !== ownerPid) {
        throw new Error(`slot ${slot} is held by pid ${record.ownerPid}, not ${ownerPid}; not released`);
    }
    removeSlotDir(root, slot);
}
/**
 * Why slot `slot` is not to be torn down without `--force`, or null when it is
 * free to go. A stack outlives the script that started it, so its containers
 * count like a running owner: a mistyped number names somebody else's stack,
 * and the refusal says whose.
 */
function teardownRefusal(root, slot, io = exports.defaultSlotIo) {
    const status = slotStatus(root, slot, io);
    if (!status?.record)
        return `slot ${slot} has no owner record; nothing to tear down`;
    if (status.state === 'stale')
        return null;
    return `slot ${slot} (${status.record.prefix}, "${status.record.label}", ${formatAge(status.ageMs)} old) is in use: ${status.reason}. `
        + 'Pass --force only if that stack is yours.';
}
/** `docker compose -p <project> down -v --remove-orphans` for each of the slot's projects. */
function composeDown(record) {
    for (const project of record.projects) {
        (0, node_child_process_1.execFileSync)('docker', ['compose', '-p', project, 'down', '-v', '--remove-orphans'], { stdio: ['ignore', 'inherit', 'inherit'] });
    }
}
/**
 * Acquires a slot, runs `command` with the slot's environment (`slotEnv`), then
 * tears the slot's stack down and releases it: on success, on failure, and on
 * SIGINT / SIGTERM / SIGHUP, which are passed to the command first. Resolves
 * to the command's exit code (128 + signal number when a signal ended it).
 *
 * When the teardown fails the slot is kept: its containers may still hold the
 * ports, and the slot frees itself once they are gone.
 */
async function runInSlot(opts, io = exports.defaultSlotIo) {
    const record = await acquireSlot(opts, opts.wait, io);
    opts.onAcquired?.(record);
    opts.wait.log(`slot ${record.slot}: ${record.prefix}, ${(0, stack_ports_1.esploraServer)(opts.env)} :${record.ports[(0, stack_ports_1.esploraServer)(opts.env)]}, bitcoind :${record.ports.bitcoindRpc}`);
    const teardown = opts.teardown ?? composeDown;
    const child = (0, node_child_process_1.spawn)(opts.command, [...opts.args], {
        stdio: 'inherit',
        env: { ...(opts.env ?? process.env), ...(0, stack_ports_1.slotEnv)(record.slot, record.kind, (0, stack_ports_1.esploraServer)(opts.env)) },
    });
    const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'];
    const forward = (sig) => {
        child.kill(sig);
    };
    for (const s of signals)
        process.on(s, forward);
    const code = await new Promise((resolve) => {
        child.once('error', (err) => {
            opts.wait.log(`${opts.command}: ${err.message}`);
            resolve(127);
        });
        child.once('exit', (c, sig) => resolve(c ?? 128 + (sig ? os.constants.signals[sig] : 0)));
    });
    for (const s of signals)
        process.off(s, forward);
    try {
        teardown(record);
    }
    catch (err) {
        opts.wait.log(`slot ${record.slot}: teardown failed, slot kept until its containers are gone: ${err.message.split('\n')[0]}`);
        return code === 0 ? 1 : code;
    }
    releaseSlot(opts.root, record.slot, record.ownerPid);
    return code;
}
//# sourceMappingURL=stack-slots.js.map