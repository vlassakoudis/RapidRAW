import { useMemo } from 'react';
import i18n from 'i18next';
import { useTranslation } from 'react-i18next';

// Texts live in their own namespace so the project's locale files stay untouched.
export const SD_NS = 'sdImport';

const fr = {
  homeButton: 'Importer la carte SD',
  libraryTooltip: 'Importer la carte SD',
  cardDetected: '{{name}} détectée',
  pendingPill_one: '{{count}} backup en attente',
  pendingPill_other: '{{count}} backups en attente',
  title: 'Importer la carte SD',
  subtitle: 'Copie sur ton Mac pour travailler, backup sur le NAS.',
  card: 'Carte',
  waitingCard: 'Insère une carte SD…',
  waitingCardHint: 'Elle sera détectée automatiquement dès qu’elle apparaît dans le Finder.',
  scanning: 'Analyse…',
  cardStats: '{{count}} photos · {{size}}',
  session: 'Séance',
  sessionPlaceholder: 'Nom de la séance (ex. Mariage Dupont)',
  destinations: 'Destinations',
  mac: 'Mac',
  macRole: 'Travail',
  nas: 'NAS',
  nasRole: 'Backup',
  notConfigured: 'Non configuré',
  choose: 'Choisir',
  change: 'Modifier',
  available: 'Accessible',
  unavailable: 'Introuvable',
  chooseMacTitle: 'Dossier de travail sur le Mac',
  chooseNasTitle: 'Dossier de backup sur le NAS',
  options: 'Options',
  deleteAfter: 'Vider la carte après le backup',
  on: 'Activé',
  off: 'Désactivé',
  deleteAfterHint:
    'Seules les photos importées sont supprimées, et seulement après relecture et vérification de leurs copies sur le Mac et sur le NAS.',
  nasMissingWarning:
    'Le NAS est introuvable. Les photos seront copiées sur le Mac, le backup sera mis en attente et la carte ne sera pas vidée.',
  nasNotSetWarning: 'Aucun dossier NAS : pas de backup, et la carte ne sera pas vidée.',
  cancel: 'Annuler',
  close: 'Fermer',
  importCount_one: 'Importer {{count}} photo',
  importCount_other: 'Importer {{count}} photos',
  nothingSelected: 'Aucune photo sélectionnée',
  selectedCount: '{{count}} / {{total}} sélectionnées',
  selectAll: 'Tout',
  selectNew: 'Nouvelles',
  selectNone: 'Aucune',
  imported: 'Importée',
  noPhotos: 'Aucune photo sur cette carte.',
  unknownDate: 'Date inconnue',
  phaseMac: 'Copie sur le Mac',
  phaseNas: 'Backup sur le NAS',
  phaseDelete: 'Nettoyage de la carte',
  waiting: 'En attente',
  done: 'Terminé',
  remaining: '{{time}} restantes',
  stop: 'Arrêter',
  stopping: 'Arrêt…',
  resultTitle: 'Import terminé',
  resultTitleWarn: 'Import terminé avec des alertes',
  resultTitleCancelled: 'Import arrêté',
  resultCopied: '{{count}} photos · {{size}} copiées et vérifiées sur le Mac',
  resultBackedUp: '{{count}} sauvegardées sur le NAS',
  resultBackupPending: 'Backup NAS en attente : tu pourras le terminer depuis la page d’accueil.',
  resultDeleted: '{{count}} supprimées de la carte',
  resultSkipped: '{{count}} déjà importées, ignorées',
  resultNothing: 'Aucune nouvelle photo sur la carte.',
  failures_one: '{{count}} erreur',
  failures_other: '{{count}} erreurs',
  openSession: 'Ouvrir la séance',
  eject: 'Éjecter la carte',
  ejected: 'Carte éjectée',
  ejectFailed: 'Impossible d’éjecter la carte : {{error}}',
  pendingTitle: 'Backups en attente',
  pendingResume: 'Terminer le backup',
  backupDoneTitle: 'Backup terminé',
  backupDone: '{{count}} fichiers copiés sur le NAS.',
  backupStillPending: 'Le NAS est toujours introuvable.',
  error: 'Erreur : {{error}}',
};

const en: typeof fr = {
  homeButton: 'Import SD card',
  libraryTooltip: 'Import SD card',
  cardDetected: '{{name}} detected',
  pendingPill_one: '{{count}} pending backup',
  pendingPill_other: '{{count}} pending backups',
  title: 'Import SD card',
  subtitle: 'Copy to your Mac to work on, back up to the NAS.',
  card: 'Card',
  waitingCard: 'Insert an SD card…',
  waitingCardHint: 'It will be detected automatically as soon as it shows up in Finder.',
  scanning: 'Scanning…',
  cardStats: '{{count}} photos · {{size}}',
  session: 'Session',
  sessionPlaceholder: 'Session name (e.g. Smith wedding)',
  destinations: 'Destinations',
  mac: 'Mac',
  macRole: 'Working copy',
  nas: 'NAS',
  nasRole: 'Backup',
  notConfigured: 'Not configured',
  choose: 'Choose',
  change: 'Change',
  available: 'Available',
  unavailable: 'Not found',
  chooseMacTitle: 'Working folder on the Mac',
  chooseNasTitle: 'Backup folder on the NAS',
  options: 'Options',
  deleteAfter: 'Clear the card after backup',
  on: 'On',
  off: 'Off',
  deleteAfterHint:
    'Only imported photos are deleted, and only after their Mac and NAS copies have been read back and verified.',
  nasMissingWarning:
    'The NAS cannot be found. Photos will be copied to the Mac, the backup will be queued and the card will not be cleared.',
  nasNotSetWarning: 'No NAS folder: no backup, and the card will not be cleared.',
  cancel: 'Cancel',
  close: 'Close',
  importCount_one: 'Import {{count}} photo',
  importCount_other: 'Import {{count}} photos',
  nothingSelected: 'No photo selected',
  selectedCount: '{{count}} / {{total}} selected',
  selectAll: 'All',
  selectNew: 'New',
  selectNone: 'None',
  imported: 'Imported',
  noPhotos: 'No photos on this card.',
  unknownDate: 'Unknown date',
  phaseMac: 'Copying to the Mac',
  phaseNas: 'Backing up to the NAS',
  phaseDelete: 'Clearing the card',
  waiting: 'Waiting',
  done: 'Done',
  remaining: '{{time}} left',
  stop: 'Stop',
  stopping: 'Stopping…',
  resultTitle: 'Import complete',
  resultTitleWarn: 'Import complete with warnings',
  resultTitleCancelled: 'Import stopped',
  resultCopied: '{{count}} photos · {{size}} copied and verified on the Mac',
  resultBackedUp: '{{count}} backed up to the NAS',
  resultBackupPending: 'NAS backup pending: you can finish it from the home page.',
  resultDeleted: '{{count}} deleted from the card',
  resultSkipped: '{{count}} already imported, skipped',
  resultNothing: 'No new photos on the card.',
  failures_one: '{{count}} error',
  failures_other: '{{count}} errors',
  openSession: 'Open session',
  eject: 'Eject card',
  ejected: 'Card ejected',
  ejectFailed: 'Could not eject the card: {{error}}',
  pendingTitle: 'Pending backups',
  pendingResume: 'Finish backup',
  backupDoneTitle: 'Backup complete',
  backupDone: '{{count}} files copied to the NAS.',
  backupStillPending: 'The NAS still cannot be found.',
  error: 'Error: {{error}}',
};

let registered = false;

// i18next only exposes addResourceBundle once init() has run, which may happen after this module loads.
export function registerSdImportTranslations() {
  if (registered) return;
  if (!i18n.isInitialized) {
    i18n.on('initialized', registerSdImportTranslations);
    return;
  }
  registered = true;
  i18n.addResourceBundle('fr', SD_NS, fr, true, true);
  i18n.addResourceBundle('en', SD_NS, en, true, true);
}

registerSdImportTranslations();

export type SdT = (key: string, options?: Record<string, unknown>) => string;

/** Translation hook for this namespace (kept untyped: the project's i18n types only know its own keys). */
export function useSdT(): { t: SdT; locale: string } {
  const { i18n: instance } = useTranslation();
  registerSdImportTranslations();
  const language = instance.language;
  const t = useMemo(
    () => (instance.getFixedT as unknown as (lng: string, ns: string) => SdT)(language, SD_NS),
    [instance, language],
  );
  return { t, locale: language };
}
