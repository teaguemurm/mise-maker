import React from 'react';
import type { ReviewLedgerApi } from './useReviewLedger.ts';

/**
 * Internal React Context provided around mounted custom tabs so `@mise-maker/sdk`
 * hooks like `useCustomReview(tabId)` work seamlessly with or without passing `ctx.ledgerApi`.
 */
export const CustomTabLedgerContext = React.createContext<ReviewLedgerApi | null>(null);
