import type { AnswerResult } from '../question-answer/types';

export const QUICK_LOOKUP_PORT = 'toolbox:quick-lookup:v1';

export type QuickLookupSource = 'auto' | 'local' | 'bank' | 'ai';

export interface QuickLookupMatch {
  stem: string;
  answer: string;
  exact: boolean;
}

export interface QuickLookupResult {
  status: 'found' | 'not-found';
  source: 'local-bank' | 'bank' | 'bank-ai' | 'ai' | 'none';
  answerText: string;
  message?: string;
  matches?: QuickLookupMatch[];
  tags?: AnswerResult['tags'];
  missingConfig?: 'bank' | 'ai' | 'any';
}
