import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  applyAutoDetectedSteps,
  defaultOnboardingState,
  getOnboardingProgress,
  isStepAutoDetected,
  isStepCompleted,
  ONBOARDING_STORAGE_KEY,
  parseOnboardingState,
  resetOnboardingChecklist,
  toggleOnboardingStep,
  type OnboardingProgress,
  type OnboardingStepId,
  type PersistedOnboardingState,
} from '../shared/onboarding.ts';

export interface OnboardingApi {
  state: PersistedOnboardingState;
  progress: OnboardingProgress;
  isCompleted: (id: OnboardingStepId) => boolean;
  isAutoDetected: (id: OnboardingStepId) => boolean;
  openDrawer: () => void;
  closeDrawer: () => void;
  toggleDrawer: () => void;
  completeWelcomeSetup: () => void;
  reopenWelcomeSetup: () => void;
  dismissWorkspacePrompt: () => void;
  markAutoSteps: (detected: Partial<Record<OnboardingStepId, boolean>>) => void;
  toggleStep: (id: OnboardingStepId) => void;
  resetChecklist: () => void;
}

function loadInitialState(): PersistedOnboardingState {
  if (typeof window === 'undefined') return defaultOnboardingState();
  try {
    return parseOnboardingState(window.localStorage.getItem(ONBOARDING_STORAGE_KEY));
  } catch {
    return defaultOnboardingState();
  }
}

export function useOnboarding(): OnboardingApi {
  const [state, setState] = useState<PersistedOnboardingState>(loadInitialState);

  useEffect(() => {
    try {
      window.localStorage.setItem(ONBOARDING_STORAGE_KEY, JSON.stringify(state));
    } catch {
      // ignore storage quota / privacy restrictions
    }
  }, [state]);

  const openDrawer = useCallback(() => {
    setState((prev) => (prev.drawerOpen ? prev : { ...prev, drawerOpen: true }));
  }, []);

  const closeDrawer = useCallback(() => {
    setState((prev) => (!prev.drawerOpen ? prev : { ...prev, drawerOpen: false }));
  }, []);

  const toggleDrawer = useCallback(() => {
    setState((prev) => ({ ...prev, drawerOpen: !prev.drawerOpen }));
  }, []);

  const completeWelcomeSetup = useCallback(() => {
    setState((prev) =>
      prev.welcomeSetupCompleted ? prev : { ...prev, welcomeSetupCompleted: true }
    );
  }, []);

  const reopenWelcomeSetup = useCallback(() => {
    setState((prev) =>
      !prev.welcomeSetupCompleted ? prev : { ...prev, welcomeSetupCompleted: false }
    );
  }, []);

  const dismissWorkspacePrompt = useCallback(() => {
    setState((prev) =>
      prev.workspacePromptDismissed ? prev : { ...prev, workspacePromptDismissed: true }
    );
  }, []);

  const markAutoSteps = useCallback((detected: Partial<Record<OnboardingStepId, boolean>>) => {
    setState((prev) => applyAutoDetectedSteps(prev, detected));
  }, []);

  const toggleStep = useCallback((id: OnboardingStepId) => {
    setState((prev) => toggleOnboardingStep(prev, id));
  }, []);

  const resetChecklist = useCallback(() => {
    setState((prev) => resetOnboardingChecklist(prev));
  }, []);

  const progress = useMemo(() => getOnboardingProgress(state), [state]);
  const isCompleted = useCallback((id: OnboardingStepId) => isStepCompleted(state, id), [state]);
  const isAutoDetected = useCallback(
    (id: OnboardingStepId) => isStepAutoDetected(state, id),
    [state]
  );

  return {
    state,
    progress,
    isCompleted,
    isAutoDetected,
    openDrawer,
    closeDrawer,
    toggleDrawer,
    completeWelcomeSetup,
    reopenWelcomeSetup,
    dismissWorkspacePrompt,
    markAutoSteps,
    toggleStep,
    resetChecklist,
  };
}
