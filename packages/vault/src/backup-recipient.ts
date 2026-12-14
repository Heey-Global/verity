import { Encrypter } from 'age-encryption';

export const BACKUP_RECIPIENT_REQUEST_MAX_BYTES = 4096;

const nativeRecipient =
  /^(?:age1[023456789acdefghjklmnpqrstuvwxyz]{58}|age1pq1[023456789acdefghjklmnpqrstuvwxyz]{1952})$/;

/** Restrict backups to native public recipients and let age check their encoding. */
export function isBackupRecipient(recipient: string): boolean {
  if (!nativeRecipient.test(recipient)) return false;
  try {
    new Encrypter().addRecipient(recipient);
    return true;
  } catch {
    return false;
  }
}
