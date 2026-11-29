import { SettingsCompatibility } from './settings-compatibility.js';
import type {
  GoogleConnectionStore,
  SessionGmailConnection,
  SessionCalendarConnection,
  SessionContactsConnection,
} from './google-connections.js';

/** Legacy Google connection entry points remain overridable prototype methods. */
export abstract class GoogleConnectionCompatibility extends SettingsCompatibility {
  protected abstract readonly googleConnections: Pick<
    GoogleConnectionStore,
    | 'getGoogleServiceCredentials'
    | 'countLegacyProjectGoogleSessions'
    | 'getProjectGoogleConnection'
    | 'enableProjectGoogleConnection'
    | 'disableProjectGoogleConnection'
    | 'getSessionGmailConnection'
    | 'enableSessionGmail'
    | 'disableSessionGmail'
    | 'clearSessionGmailConnections'
    | 'getSessionCalendarConnection'
    | 'enableSessionCalendar'
    | 'disableSessionCalendar'
    | 'clearSessionCalendarConnections'
    | 'getSessionContactsConnection'
    | 'enableSessionContacts'
    | 'disableSessionContacts'
    | 'clearSessionContactsConnections'
  >;

  /** Credentials for the Google account `userId` uses in this session; none for
   *  anyone else's account and none without a person (ADR 0023 §3). */
  async getGoogleServiceCredentials(
    sessionId: string,
    service: 'gmail' | 'calendar' | 'contacts',
    userId: string | undefined,
  ) {
    return this.googleConnections.getGoogleServiceCredentials(sessionId, service, userId);
  }

  async countLegacyProjectGoogleSessions(
    projectId: string,
    service: 'gmail' | 'calendar' | 'contacts',
  ): Promise<number> {
    return this.googleConnections.countLegacyProjectGoogleSessions(projectId, service);
  }

  async getProjectGoogleConnection(projectId: string, service: 'gmail' | 'calendar' | 'contacts') {
    return this.googleConnections.getProjectGoogleConnection(projectId, service);
  }

  async enableProjectGoogleConnection(
    projectId: string,
    service: 'gmail' | 'calendar' | 'contacts',
    accountEmail: string,
    userId: string,
  ): Promise<void> {
    return this.googleConnections.enableProjectGoogleConnection(
      projectId,
      service,
      accountEmail,
      userId,
    );
  }

  async disableProjectGoogleConnection(
    projectId: string,
    service: 'gmail' | 'calendar' | 'contacts',
    userId: string,
  ): Promise<void> {
    return this.googleConnections.disableProjectGoogleConnection(projectId, service, userId);
  }

  async getSessionGmailConnection(
    sessionId: string,
    userId: string | undefined,
  ): Promise<SessionGmailConnection | undefined> {
    return this.googleConnections.getSessionGmailConnection(sessionId, userId);
  }

  async enableSessionGmail(
    sessionId: string,
    accountEmail: string,
    userId: string,
  ): Promise<SessionGmailConnection> {
    return this.googleConnections.enableSessionGmail(sessionId, accountEmail, userId);
  }

  async disableSessionGmail(sessionId: string): Promise<void> {
    return this.googleConnections.disableSessionGmail(sessionId);
  }

  async clearSessionGmailConnections(): Promise<void> {
    return this.googleConnections.clearSessionGmailConnections();
  }

  async getSessionCalendarConnection(
    sessionId: string,
    userId: string | undefined,
  ): Promise<SessionCalendarConnection | undefined> {
    return this.googleConnections.getSessionCalendarConnection(sessionId, userId);
  }

  async enableSessionCalendar(
    sessionId: string,
    accountEmail: string,
    userId: string,
  ): Promise<SessionCalendarConnection> {
    return this.googleConnections.enableSessionCalendar(sessionId, accountEmail, userId);
  }

  async disableSessionCalendar(sessionId: string): Promise<void> {
    return this.googleConnections.disableSessionCalendar(sessionId);
  }

  async clearSessionCalendarConnections(): Promise<void> {
    return this.googleConnections.clearSessionCalendarConnections();
  }

  async getSessionContactsConnection(
    sessionId: string,
    userId: string | undefined,
  ): Promise<SessionContactsConnection | undefined> {
    return this.googleConnections.getSessionContactsConnection(sessionId, userId);
  }

  async enableSessionContacts(
    sessionId: string,
    accountEmail: string,
    userId: string,
  ): Promise<SessionContactsConnection> {
    return this.googleConnections.enableSessionContacts(sessionId, accountEmail, userId);
  }

  async disableSessionContacts(sessionId: string): Promise<void> {
    return this.googleConnections.disableSessionContacts(sessionId);
  }

  async clearSessionContactsConnections(): Promise<void> {
    return this.googleConnections.clearSessionContactsConnections();
  }
}
