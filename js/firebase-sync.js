/**
 * Ron's Chicken Firebase Real-Time Cloud Sync Engine
 * Enables seamless multi-device data synchronization across Laptop, Smartphone, and Tablet
 * 100% Free Forever via Google Firebase Spark Tier
 */

const FIREBASE_STORAGE_KEY = 'rons_payroll_firebase_config_v1';
const PENDING_SYNC_KEY = 'rons_payroll_pending_cloud_sync_v1';
const SYNC_COLLECTION = 'branches';
const SYNC_DOC_ID = 'cugman_branch';

const DEFAULT_FIREBASE_CONFIG = {
  apiKey: "AIzaSyDOCehcvMJlR-dnQL2JqQGrz3UJb1pgMmw",
  authDomain: "rons-chicken-payroll.firebaseapp.com",
  projectId: "rons-chicken-payroll",
  storageBucket: "rons-chicken-payroll.firebasestorage.app",
  messagingSenderId: "638631328440",
  appId: "1:638631328440:web:a24ac1117d61821e31124d",
  measurementId: "G-3REF4JJG00"
};

function getSafeStorage() {
  if (typeof window !== 'undefined' && window.safeStorage) {
    return window.safeStorage;
  }
  return {
    getItem(k) { try { return localStorage.getItem(k); } catch(e) { return null; } },
    setItem(k, v) { try { localStorage.setItem(k, v); } catch(e) {} },
    removeItem(k) { try { localStorage.removeItem(k); } catch(e) {} }
  };
}

class FirebaseSync {
  static getSavedConfig() {
    try {
      const stored = getSafeStorage().getItem(FIREBASE_STORAGE_KEY);
      if (stored) return JSON.parse(stored);
    } catch (e) {}
    return DEFAULT_FIREBASE_CONFIG;
  }

  static saveConfig(config) {
    try {
      getSafeStorage().setItem(FIREBASE_STORAGE_KEY, JSON.stringify(config));
      return true;
    } catch (e) {
      return false;
    }
  }

  static removeConfig() {
    try {
      const currentUser = (window.DB && typeof window.DB.getCurrentUser === 'function')
        ? window.DB.getCurrentUser()
        : null;
      if (currentUser && currentUser.role !== 'admin' && !currentUser.permissions?.all) {
        console.warn("[FirebaseSync] Blocked disconnect attempt by non-admin user.");
        return false;
      }
      getSafeStorage().removeItem(FIREBASE_STORAGE_KEY);
      if (FirebaseSync.unsubscribeListener) {
        FirebaseSync.unsubscribeListener();
        FirebaseSync.unsubscribeListener = null;
      }
      FirebaseSync.isInitialized = false;
      FirebaseSync.db = null;
      FirebaseSync.updateStatusPill('disconnected');
      return true;
    } catch (e) {
      return false;
    }
  }

  static hasPendingSync() {
    return getSafeStorage().getItem(PENDING_SYNC_KEY) === '1';
  }

  static markPendingSync(isPending) {
    if (isPending) {
      getSafeStorage().setItem(PENDING_SYNC_KEY, '1');
    } else {
      getSafeStorage().removeItem(PENDING_SYNC_KEY);
    }
  }

  /**
   * Dynamically ensure Firebase SDK scripts are loaded
   */
  static async loadFirebaseSDK() {
    if (typeof window.firebase !== 'undefined' && window.firebase.firestore) {
      return true;
    }

    const loadScript = (src) => {
      return new Promise((resolve, reject) => {
        if (document.querySelector(`script[src="${src}"]`)) return resolve();
        const s = document.createElement('script');
        s.src = src;
        s.onload = () => resolve();
        s.onerror = () => reject(new Error(`Failed to load ${src}`));
        document.head.appendChild(s);
      });
    };

    try {
      await loadScript('https://www.gstatic.com/firebasejs/10.8.0/firebase-app-compat.js');
      await loadScript('https://www.gstatic.com/firebasejs/10.8.0/firebase-firestore-compat.js');
      return true;
    } catch (err) {
      console.warn("[FirebaseSync] SDK Load Warning:", err);
      return false;
    }
  }

  /**
   * Initialize Firebase with provided config or saved config
   */
  static async init(customConfig = null) {
    const config = customConfig || this.getSavedConfig();
    if (!config || !config.projectId || !config.apiKey) {
      this.updateStatusPill('disconnected');
      return false;
    }

    try {
      this.updateStatusPill('connecting');
      const sdkLoaded = await this.loadFirebaseSDK();
      if (!sdkLoaded) {
        this.updateStatusPill('error', 'SDK Load Failed');
        return false;
      }

      if (!window.firebase.apps.length) {
        window.firebase.initializeApp(config);
      }
      this.db = window.firebase.firestore();
      this.isInitialized = true;
      this.saveConfig(config);

      // Start listening to real-time changes
      this.startRealtimeListener();
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        this.updateStatusPill('offline');
      } else if (this.hasPendingSync()) {
        this.pushLocalToCloud();
      } else {
        this.updateStatusPill('connected');
      }
      console.log("[FirebaseSync] Connected to Firebase Firestore project:", config.projectId);
      return true;
    } catch (err) {
      console.error("[FirebaseSync] Init Error:", err);
      this.updateStatusPill('error', err.message);
      return false;
    }
  }

  /**
   * Start Real-Time Firestore Listener
   */
  static startRealtimeListener() {
    if (!this.db || !this.isInitialized) return;
    if (this.unsubscribeListener) {
      this.unsubscribeListener();
    }

    const docRef = this.db.collection(SYNC_COLLECTION).doc(SYNC_DOC_ID);

    this.unsubscribeListener = docRef.onSnapshot((doc) => {
      if (doc.exists) {
        const remoteData = doc.data();
        if (remoteData && remoteData.payload) {
          const lastRemoteUpdated = remoteData.updatedAt || 0;
          const lastLocalUpdated = parseInt(getSafeStorage().getItem('rons_payroll_last_local_edit') || '0', 10);

          // If remote is newer than local or if local has never synced, apply it
          if (lastRemoteUpdated > lastLocalUpdated) {
            console.log("[FirebaseSync] Ingesting newer real-time data from Cloud...");
            if (window.DB && typeof window.DB.importBackupJson === 'function') {
              window.DB.importBackupJson(remoteData.payload);
              getSafeStorage().setItem('rons_payroll_last_local_edit', lastRemoteUpdated.toString());
              if (typeof window.renderApp === 'function') {
                window.renderApp();
              }
            }
          }
        }
      } else {
        // Document does not exist yet; push initial seed data
        console.log("[FirebaseSync] Creating initial cloud document for Cugman branch...");
        this.pushLocalToCloud(true);
      }
      this.updateStatusPill('connected');
    }, (error) => {
      console.warn("[FirebaseSync] Listener Error:", error);
      this.updateStatusPill('error', error.message);
    });
  }

  /**
   * Push current local database to Firebase Cloud
   */
  static async pushLocalToCloud(isInitial = false) {
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      this.markPendingSync(true);
      this.updateStatusPill('offline');
      return false;
    }
    if (!this.db || !this.isInitialized) {
      this.markPendingSync(true);
      this.updateStatusPill('offline');
      return false;
    }

    try {
      this.updateStatusPill('syncing');
      const now = Date.now();
      getSafeStorage().setItem('rons_payroll_last_local_edit', now.toString());

      const fullData = (window.DB && typeof window.DB.getFullBackupData === 'function')
        ? window.DB.getFullBackupData('Cloud Live Sync')
        : null;

      if (!fullData || !fullData.payload) return false;

      const docRef = this.db.collection(SYNC_COLLECTION).doc(SYNC_DOC_ID);
      await docRef.set({
        updatedAt: now,
        updatedAtFormatted: new Date().toLocaleString(),
        deviceInfo: navigator.userAgent.includes('Mobi') ? 'Mobile Smartphone' : 'Desktop / Laptop',
        payload: fullData.payload
      }, { merge: true });

      this.markPendingSync(false);
      this.updateStatusPill('connected');
      console.log("[FirebaseSync] Successfully synced local database to Cloud Firestore.");
      return true;
    } catch (err) {
      console.error("[FirebaseSync] Push Error:", err);
      this.markPendingSync(true);
      this.updateStatusPill('offline', err.message);
      return false;
    }
  }

  /**
   * Update visual status indicator in the top navbar and modal
   */
  static updateStatusPill(status, message = '') {
    this.lastStatus = status;
    const pill = document.getElementById('firebase-sync-pill');
    if (pill) {
      if (status === 'connected') {
        pill.innerHTML = `
          <span style="font-size: 0.78rem; line-height: 1;">🟢</span>
          <span style="color: #10b981; font-weight: 700;">Cloud Synced</span>
        `;
        pill.title = "Real-time Cloud Synchronization Active across all devices";
      } else if (status === 'syncing' || status === 'connecting') {
        pill.innerHTML = `
          <span style="width: 8px; height: 8px; border-radius: 50%; background: #f59e0b; box-shadow: 0 0 8px #f59e0b; display: inline-block; animation: pulse 1s infinite;"></span>
          <span style="color: #f59e0b; font-weight: 700;">Syncing Cloud...</span>
        `;
        pill.title = "Connecting / Syncing with Google Cloud Firestore...";
      } else {
        pill.innerHTML = `
          <span style="font-size: 0.78rem; line-height: 1;">🟡</span>
          <span style="color: #f59e0b; font-weight: 700;">Offline – Waiting to Sync</span>
        `;
        pill.title = message
          ? `Offline – Waiting to Sync (${message}). Changes are saved locally and will auto-sync when reconnected.`
          : "Offline – Waiting to Sync. All entries are saved locally and will auto-push to Firebase the second internet returns.";
      }
    }

    const modalStatus = document.getElementById('modal-cloud-status-card');
    if (modalStatus) {
      if (status === 'connected') {
        modalStatus.innerHTML = `
          <div style="display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 0.5rem;">
            <div style="display: flex; align-items: center; gap: 0.5rem;">
              <div style="width: 10px; height: 10px; border-radius: 50%; background: #10b981; box-shadow: 0 0 10px #10b981;"></div>
              <strong style="color: var(--text-primary); font-size: 0.9rem;">Cloud Sync Status: CONNECTED &amp; LIVE</strong>
            </div>
            <span class="pill pill-emerald" style="font-size: 0.72rem;">Google Firestore Real-Time</span>
          </div>
          <p style="font-size: 0.78rem; color: var(--text-secondary); margin-top: 0.5rem; line-height: 1.45;">
            Connected to project: <code>rons-chicken-payroll</code>. Real-time multi-device sync is active across your Laptop, Smartphone, and Tablet.
          </p>
        `;
      } else if (status === 'offline') {
        modalStatus.innerHTML = `
          <div style="display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 0.5rem;">
            <div style="display: flex; align-items: center; gap: 0.5rem;">
              <div style="width: 10px; height: 10px; border-radius: 50%; background: #f59e0b; box-shadow: 0 0 10px #f59e0b;"></div>
              <strong style="color: var(--text-primary); font-size: 0.9rem;">Cloud Sync Status: OFFLINE MODE (QUEUED)</strong>
            </div>
            <span class="pill pill-orange" style="font-size: 0.72rem;">Offline Capable</span>
          </div>
          <p style="font-size: 0.78rem; color: var(--text-secondary); margin-top: 0.5rem; line-height: 1.45;">
            Internet is currently disconnected. All timecards, wage edits, and attendance uploads are saved safely in local storage and will automatically push to the cloud once reconnected.
          </p>
        `;
      } else if (status === 'syncing' || status === 'connecting') {
        modalStatus.innerHTML = `
          <div style="display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 0.5rem;">
            <div style="display: flex; align-items: center; gap: 0.5rem;">
              <div style="width: 10px; height: 10px; border-radius: 50%; background: #f59e0b; box-shadow: 0 0 10px #f59e0b;"></div>
              <strong style="color: var(--text-primary); font-size: 0.9rem;">Cloud Sync Status: CONNECTING / SYNCING...</strong>
            </div>
            <span class="pill pill-orange" style="font-size: 0.72rem;">Syncing</span>
          </div>
        `;
      } else if (status === 'error') {
        modalStatus.innerHTML = `
          <div style="display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 0.5rem;">
            <div style="display: flex; align-items: center; gap: 0.5rem;">
              <div style="width: 10px; height: 10px; border-radius: 50%; background: #ef4444;"></div>
              <strong style="color: var(--text-primary); font-size: 0.9rem;">Cloud Sync Status: OFFLINE (${message})</strong>
            </div>
            <span class="pill pill-rose" style="font-size: 0.72rem;">Error</span>
          </div>
        `;
      }
    }
  }
}

FirebaseSync.isInitialized = false;
FirebaseSync.isSyncing = false;
FirebaseSync.lastStatus = 'connecting';
FirebaseSync.db = null;
FirebaseSync.unsubscribeListener = null;

// Attach to window
window.FirebaseSync = FirebaseSync;

// Auto-initialize and listen for online/offline events
if (typeof window !== 'undefined') {
  window.addEventListener('online', () => {
    console.log("[FirebaseSync] Device is back online. Syncing changes...");
    FirebaseSync.init().then(() => {
      FirebaseSync.pushLocalToCloud();
    });
  });

  window.addEventListener('offline', () => {
    console.log("[FirebaseSync] Device is offline. Operating in offline local storage mode.");
    FirebaseSync.updateStatusPill('offline');
  });

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => FirebaseSync.init());
  } else {
    FirebaseSync.init();
  }
}
