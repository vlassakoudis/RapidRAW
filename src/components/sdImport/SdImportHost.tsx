import { useCallback } from 'react';
import './i18n';
import SdImportModal from './SdImportModal';
import { useLibraryStore } from '../../store/useLibraryStore';
import { useSettingsStore } from '../../store/useSettingsStore';

interface SdImportHostProps {
  handleSelectSubfolder(path: string | null, isNewRoot?: boolean): Promise<void>;
  refreshAllFolderTrees(): Promise<void>;
}

/** Mounted once in App.tsx: the modal plus its link to the library. */
export default function SdImportHost({ handleSelectSubfolder, refreshAllFolderTrees }: SdImportHostProps) {
  const onOpenSession = useCallback(
    async (root: string, folder: string) => {
      const { rootPaths, setLibrary } = useLibraryStore.getState();
      const { appSettings, handleSettingsChange } = useSettingsStore.getState();
      const isInside = (r: string) => folder === r || folder.startsWith(r.endsWith('/') ? r : `${r}/`);

      if (!rootPaths.some(isInside)) {
        const newRootPaths = [...rootPaths, root];
        setLibrary({ rootPaths: newRootPaths });
        if (appSettings) {
          handleSettingsChange({ ...appSettings, rootFolders: newRootPaths });
        }
      }
      await handleSelectSubfolder(folder, false);
      await refreshAllFolderTrees();
    },
    [handleSelectSubfolder, refreshAllFolderTrees],
  );

  return <SdImportModal onOpenSession={onOpenSession} />;
}
