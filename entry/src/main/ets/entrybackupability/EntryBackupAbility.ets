import { BackupExtensionAbility, BundleVersion } from '@kit.CoreFileKit';

export default class EntryBackupAbility extends BackupExtensionAbility {
  onBackup(): Promise<void> {
    return Promise.resolve();
  }

  onRestore(_bundleVersion: BundleVersion): Promise<void> {
    return Promise.resolve();
  }
}
