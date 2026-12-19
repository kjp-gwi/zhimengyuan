import { create } from "zustand";
import { persist } from "zustand/middleware";

export type StudioTab = "diff" | "worktree" | "terminal" | "office";
export type DiffScope = "unstaged" | "branch" | "commit";

interface StudioState {
  open: boolean;
  activeTab: StudioTab;
  diffScope: DiffScope;
  baseRef: string;
  selectedSha: string;
  selectedFile: string;
  activeCwd: string;
  setOpen: (open: boolean) => void;
  toggleOpen: () => void;
  setActiveTab: (tab: StudioTab) => void;
  setDiffScope: (scope: DiffScope) => void;
  setBaseRef: (ref: string) => void;
  setSelectedSha: (sha: string) => void;
  setSelectedFile: (file: string) => void;
  setActiveCwd: (cwd: string) => void;
}

export const useStudioStore = create<StudioState>()(
  persist(
    (set) => ({
      open: false,
      activeTab: "diff",
      diffScope: "unstaged",
      baseRef: "HEAD~1",
      selectedSha: "",
      selectedFile: "",
      activeCwd: "",
      setOpen: (open) => set({ open }),
      toggleOpen: () => set((s) => ({ open: !s.open })),
      setActiveTab: (activeTab) => set({ activeTab, open: true }),
      setDiffScope: (diffScope) => set({ diffScope, selectedFile: "" }),
      setBaseRef: (baseRef) => set({ baseRef, selectedFile: "" }),
      setSelectedSha: (selectedSha) => set({ selectedSha, diffScope: "commit", selectedFile: "" }),
      setSelectedFile: (selectedFile) => set({ selectedFile }),
      setActiveCwd: (activeCwd) => set(s => activeCwd === s.activeCwd ? s : { activeCwd, selectedFile: "", selectedSha: "" }),
    }),
    {
      name: "zmy-zhimengyuan-studio-v1",
      partialize: (s) => ({
        activeTab: s.activeTab,
        diffScope: s.diffScope,
        baseRef: s.baseRef,
      }),
    },
  ),
);
