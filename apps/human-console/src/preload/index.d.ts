import type { HumanConsoleBridge } from '../shared/bridge';

declare global {
  interface Window {
    humanConsoleBridge?: HumanConsoleBridge;
  }
}

export {};
