export {};

declare global {
  interface Window {
    clinicOS?: {
      desktop: boolean;
      platform: string;
      discoverBranches: () => Promise<Array<{ branchId: string; branchName: string; address: string }>>;
    };
  }
}
