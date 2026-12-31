import { z } from 'zod';

// Zod's JIT capability probe itself violates script-src; configure before client schemas load.
z.config({ jitless: true });
