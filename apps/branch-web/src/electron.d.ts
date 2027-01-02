export {};

declare global {
  interface Window {
    clinicOS?: {
      desktop: boolean;
      platform: string;
      discoverBranches: () => Promise<Array<{ branchId: string; branchName: string; address: string }>>;
      localBranchConfigured: () => Promise<boolean>;
      localBranchStatus: () => Promise<{ configured: boolean; error: string }>;
      retryLocalBranch: () => Promise<{ started: boolean }>;
      installLocalDatabase: () => Promise<{ installed: boolean }>;
      setupLocalBranch: (input: { branchName: string; timezone: string; databaseAdminUrl: string; databaseName: string; databaseUser: string; adminEmail: string; adminName: string; adminPassword: string }) => Promise<{ branchId: string; branchName: string }>;
      onSetupProgress: (callback: (message: string) => void) => () => void;
    };
  }
}
