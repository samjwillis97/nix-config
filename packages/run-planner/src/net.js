// Fetch plumbing shared by the API modules. No app state, no DOM.

const DEFAULT_TRIES = 3;
const RETRY_STATUS = 429;
const RETRY_BASE_MS = 1500;
const RETRY_JITTER_MS = 500;

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// JSON GET with a retry on 429. Network failures become a message naming the
// host, because a blocked request and a 500 read the same to a visitor.
export async function getJSON(u, tries = DEFAULT_TRIES) {
  let r;

  for (let a = 0; a < tries; a++) {
    try {
      r = await fetch(u);
    } catch {
      throw new Error(`Couldn't reach ${new URL(u).host} (network or browser blocked it).`);
    }
    if (r.status !== RETRY_STATUS) {
      break;
    }
    await sleep(RETRY_BASE_MS * (a + 1) + Math.random() * RETRY_JITTER_MS);
  }

  if (!r.ok) {
    throw new Error(`${r.status} from ${new URL(u).host}`);
  }

  return r.json();
}

// Runs `fn` over `items` with `n` workers sharing one cursor.
export async function pool(items, n, fn) {
  let i = 0;
  const run = async () => {
    while (i < items.length) {
      const k = i++;
      await fn(items[k], k);
    }
  };

  await Promise.all(Array.from({ length: n }, run));
}
