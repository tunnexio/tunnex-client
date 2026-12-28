import type { BeamSharedView, BeamAction, BeamCreate, BeamTarget, BeamView, BeamShare, BeamGrantsPreview, BeamGrantsImpact, BeamInventory } from "../main/beamtypes";
import { contextBridge, ipcRenderer } from "electron";

// The ONLY privileged surface exposed to the renderer (contextIsolation on,
// nodeIntegration off, sandbox on). VERB-SPECIFIC + promise-based, NO generic
// invoke(channel, args) passthrough, which would make the allowlist decorative.
// The raw bearer token is NEVER exposed here (no getToken). Managed control-plane
// calls stay in main behind these verb-specific IPC methods. tunnel.* is reserved
// for S6.3.
const api = {
  notices: {
    list: ():Promise<import("../main/notificationinbox").ClientNotice[]> => ipcRenderer.invoke("notices:list"),
    markRead: (id:string):Promise<void> => ipcRenderer.invoke("notices:markRead",id),
    onChanged: (cb:()=>void):(()=>void) => {const listener=()=>cb();ipcRenderer.on("notices:changed",listener);return ()=>ipcRenderer.removeListener("notices:changed",listener);},
  },
  beam: {
    view: (input?:BeamInventory):Promise<BeamView> => ipcRenderer.invoke("beam:view",input),
    shared: (input?:BeamInventory):Promise<BeamSharedView> => ipcRenderer.invoke("beam:shared",input),
    notifications: ():Promise<BeamSharedView | null> => ipcRenderer.invoke("beam:notifications"),
    openSharedLink: (id:string):Promise<void> => ipcRenderer.invoke("beam:openSharedLink",id),
    checkLocal: (target:BeamTarget):Promise<{ready:boolean}> => ipcRenderer.invoke("beam:checkLocal",target),
    create: (input:BeamCreate):Promise<BeamShare> => ipcRenderer.invoke("beam:create",input),
    action: (input:BeamAction):Promise<BeamShare> => ipcRenderer.invoke("beam:action",input),
    previewGrants: (input:BeamGrantsPreview):Promise<BeamGrantsImpact> => ipcRenderer.invoke("beam:previewGrants",input),
    retry: (id:string):Promise<void> => ipcRenderer.invoke("beam:retry",id),
    idempotencyKey: ():Promise<string> => ipcRenderer.invoke("beam:idempotencyKey"),
    copyLink: (id:string):Promise<void> => ipcRenderer.invoke("beam:copyLink",id),
    openLink: (id:string):Promise<void> => ipcRenderer.invoke("beam:openLink",id),
    onShow: (cb:()=>void):(()=>void) => { let subscribed=true;let eventArrived=false;const listener=()=>{eventArrived=true;void ipcRenderer.invoke("beam:showPending");cb();};ipcRenderer.on("beam:show",listener);void ipcRenderer.invoke("beam:showPending").then((requested:unknown)=>{if(subscribed&&requested===true&&!eventArrived)cb();}).catch(()=>{});return ()=>{subscribed=false;ipcRenderer.removeListener("beam:show",listener);}; },
    onChanged: (cb:()=>void):(()=>void) => { const listener=()=>cb();ipcRenderer.on("beam:changed",listener);return ()=>ipcRenderer.removeListener("beam:changed",listener); },
  },
  auth: {
    login: (): Promise<{ fingerprint: string; expiresAt: string }> => ipcRenderer.invoke("auth:login"),
    logout: (): Promise<void> => ipcRenderer.invoke("auth:logout"),
    removeDevice: (): Promise<boolean> => ipcRenderer.invoke("auth:removeDevice"),
    status: (): Promise<{ loggedIn: boolean; expired?: boolean; fingerprint?: string; expiresAt?: string; secureStorage: boolean }> =>
      ipcRenderer.invoke("auth:status"),
  },
  // ⛔ TROUBLESHOOTING IS A FEATURE, NOT A DOCS PAGE. A user who hits a failure needs the log in
  // one click; telling them a path in a README means the path is wrong the moment it changes, and
  // this one already sent someone to the wrong directory once (npm SCOPE, not product name).
  diag: {
    logPath: (): Promise<string> => ipcRenderer.invoke("diag:logPath"),
    openLogs: (): Promise<void> => ipcRenderer.invoke("diag:openLogs"),
    readLog: (): Promise<string> => ipcRenderer.invoke("diag:readLog"),
    /** Resolves to the chosen path, or null if the user cancelled the save dialog. */
    exportLog: (): Promise<string | null> => ipcRenderer.invoke("diag:exportLog"),
    clearLog: (): Promise<void> => ipcRenderer.invoke("diag:clearLog"),
    appInfo: (): Promise<AppInfo> => ipcRenderer.invoke("diag:appInfo"),
    checkRelease: (): Promise<ReleaseCheck> => ipcRenderer.invoke("diag:checkRelease"),
    openReleaseDownload: (): Promise<void> => ipcRenderer.invoke("diag:openReleaseDownload"),
  },
  // UPD-1 in-app update. Verb-specific: the renderer can only act on the offer main already
  // checked; it never names a URL or a file.
  update: {
    state: (): Promise<UpdateState> => ipcRenderer.invoke("update:state"),
    start: (): Promise<UpdateState> => ipcRenderer.invoke("update:start"),
    cancel: (): Promise<UpdateState> => ipcRenderer.invoke("update:cancel"),
    install: (): Promise<void> => ipcRenderer.invoke("update:install"),
    onChanged: (cb: (s: UpdateState) => void): (() => void) => {
      const listener = (_e: unknown, s: UpdateState) => cb(s);
      ipcRenderer.on("update:changed", listener);
      return () => ipcRenderer.removeListener("update:changed", listener);
    },
  },
  config: {
    getServerUrl: (): Promise<string> => ipcRenderer.invoke("config:getServerUrl"),
    setServerUrl: (url: string): Promise<{ url: string; reloginRequired: boolean }> => ipcRenderer.invoke("config:setServerUrl", url),
  },
  // S6.3 tunnel control. Verb-specific like the rest, up/down/status only. The
  // renderer holds NO tunnel secret: main resolves the WG config (bearer-fetched)
  // and forwards it to the privileged helper; the renderer only sees status.
  tunnel: {
    // fullTunnel is the split-tunnel toggle INTENT (S6.4); it only takes effect when
    // a device is minted (get-or-create), an existing config is reused as-is.
    up: (fullTunnel = false): Promise<TunnelStatus> => ipcRenderer.invoke("tunnel:up", fullTunnel),
    down: (): Promise<void> => ipcRenderer.invoke("tunnel:down"),
    status: (): Promise<TunnelStatus> => ipcRenderer.invoke("tunnel:status"),
    // ⛔ THE RENDERER NEVER SEES THE FILE. It asks main to open a picker and parse; the WireGuard
    // private key inside stays in main, the same rule the minted path already follows.
    importConfig: (): Promise<ImportedProfile | null> => ipcRenderer.invoke("tunnel:importConfig"),
    importedInfo: (): Promise<ImportedProfile | null> => ipcRenderer.invoke("tunnel:importedInfo"),
    importedProfiles: (): Promise<ImportedProfile[]> => ipcRenderer.invoke("tunnel:importedProfiles"),
    selectImportedProfile: (id: string): Promise<ImportedProfile[]> => ipcRenderer.invoke("tunnel:selectImportedProfile", id),
    useManagedProfile: (): Promise<ImportedProfile[]> => ipcRenderer.invoke("tunnel:useManagedProfile"),
    forgetImported: (id?: string): Promise<ImportedProfile[]> => ipcRenderer.invoke("tunnel:forgetImported", id),
    managedOrganizations: (): Promise<ManagedOrganizationEnvelope> => ipcRenderer.invoke("tunnel:managedOrganizations"),
    selectManagedOrganization: (id: string): Promise<ManagedOrganizationEnvelope> => ipcRenderer.invoke("tunnel:selectManagedOrganization", id),
    onOrganizationSelectionRequired: (cb: () => void): (() => void) => {
      let subscribed = true;
      let initialCheckComplete = false;
      let eventArrivedDuringInitialCheck = false;
      const listener = () => {
        if (!initialCheckComplete) eventArrivedDuringInitialCheck = true;
        cb();
      };
      ipcRenderer.on("tunnel:organization-selection-required", listener);
      // A tray action may have had to create this window. The live event can then
      // precede React's subscription, so MAIN retains the pending bit and preload
      // checks it once after installing the listener. The race flag avoids a double
      // callback when the live event arrives while this invoke is in flight.
      void ipcRenderer.invoke("tunnel:organizationSelectionRequired").then((required: unknown) => {
        initialCheckComplete = true;
        if (subscribed && required === true && !eventArrivedDuringInitialCheck) cb();
      }).catch(() => {
        initialCheckComplete = true;
      });
      return () => {
        subscribed = false;
        ipcRenderer.removeListener("tunnel:organization-selection-required", listener);
      };
    },
    // Push channel for live status + the LOUD fail-closed signal (main forwards
    // the helper heartbeat / onLost). Returns an unsubscribe fn. Carries no secret.
    onStatusChanged: (cb: (s: TunnelStatus) => void): (() => void) => {
      const listener = (_e: unknown, s: TunnelStatus) => cb(s);
      ipcRenderer.on("tunnel:status-changed", listener);
      return () => ipcRenderer.removeListener("tunnel:status-changed", listener);
    },
  },
};

// TunnelStatus mirrors apps/helper (no secrets, never carries key material).
// "revoked" is CLIENT-synthesized (the helper never emits it): main sets it when the
// proactive revocation monitor detects this device was revoked/deleted server-side.
/** What main reports about an imported profile, never the key material. */
export interface ImportedProfile {
  id: string;
  name: string;
  address?: string;
  endpoint?: string;
  fullTunnel: boolean;
  active: boolean;
}

export interface ManagedOrganization {
  id: string;
  name: string;
  slug: string;
  selected: boolean;
}

export interface ManagedOrganizationEnvelope {
  organizations: ManagedOrganization[];
  enrollmentLocked: boolean;
  enrollmentRecoveryRequired?: boolean;
  enrollmentBlockedByOtherUser?: boolean;
}

export interface AppInfo {
  version: string;
  update:
    | { kind: "disabled"; reason: string; detail: string }
    | { kind: "no_feed"; reason: string; detail: string }
    | { kind: "ready" };
  /** UPD-1: true when this build updates itself from Settings, About (packaged macOS). */
  inAppUpdates?: boolean;
  /** MDM-1: the organization turned in-app updates off (configuration profile / policy). */
  updatesManaged?: boolean;
}

export type ReleaseCheck =
  | { kind: "available"; version: string; install?: "in-app" | "download" | "managed"; note?: string }
  | { kind: "current"; version: string }
  | { kind: "unavailable"; reason: string };

export type UpdateState =
  | { kind: "idle" }
  | { kind: "downloading"; version: string; received: number; total: number }
  | { kind: "verifying"; version: string }
  | { kind: "ready"; version: string }
  | { kind: "failed"; version: string; reason: string };

export interface TunnelStatus {
  state: "down" | "up" | "failed" | "revoked" | "pending_approval" | "migrate_failed" | "posture_warning" | "posture_blocked";
  interface?: string;
  last_handshake_sec?: number;
  rx_bytes?: number;
  tx_bytes?: number;
  // ⛔ THE TYPE OMITTED A FIELD THAT WAS ALREADY BEING SENT. `TunnelController.withAddress`
  // decorates every status with the device's tunnel address, and this mirror never declared it ,
  // so the renderer received the value and TypeScript said it did not exist. A type that
  // under-describes the wire is the same defect as one that over-describes it, just quieter: the
  // data is there, and the only thing missing is permission to use it.
  address?: string;
  failed_checks?: Array<{ kind: string; mode: string }>;
}

contextBridge.exposeInMainWorld("tunnex", api);

export type TunnexBridge = typeof api;
