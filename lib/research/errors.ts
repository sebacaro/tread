import type { BlockError } from '@/lib/research/blocks';

export class ResearchError extends Error {
  constructor(message: string, public status: number, public details?: BlockError[]) {
    super(message);
  }
}
