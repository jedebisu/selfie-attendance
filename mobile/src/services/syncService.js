import {
  getQueue, removeFromQueue, incrementRetry,
  getFieldCheckQueue, removeFieldCheckDraft, incrementFieldCheckRetry,
} from './offlineQueue';
import { checkConnection } from './network';
import { attendanceAPI, fieldChecksAPI, api } from './api';
import * as FileSystem from 'expo-file-system/legacy';
import { cacheTodaySummary } from './cache';

let isSyncing = false;
let syncListeners = [];

const addSyncListener = (callback) => {
  syncListeners.push(callback);
  return () => {
    syncListeners = syncListeners.filter(l => l !== callback);
  };
};

const notifyListeners = (status, count) => {
  syncListeners.forEach(cb => cb(status, count));
};

// Upload one locally captured photo and return the server URL.
// Field check drafts store device file URIs, which the dashboard cannot open,
// so the file has to be sent to the server before the check is submitted.
const uploadDraftPhoto = async (entry, uri, name) => {
  if (!uri) return null;
  const formData = new FormData();
  formData.append('photo', { uri, type: 'image/jpeg', name });
  if (entry.latitude && entry.longitude) {
    formData.append('latitude', String(entry.latitude));
    formData.append('longitude', String(entry.longitude));
  }
  formData.append('timestamp', new Date().toISOString());
  const response = await api.post('/field-checks/upload-photo', formData, {
    headers: { 'Content-Type': 'multipart/form-data' },
  });
  return response.data.photo_url;
};

// Send offline field checks that were saved while the technician had no signal.
const processFieldCheckQueue = async () => {
  const queue = await getFieldCheckQueue();

  for (const entry of queue) {
    try {
      const connected = await checkConnection();
      if (!connected) break;

      const selfieUri = await uploadDraftPhoto(entry, entry.selfieUri, 'selfie.jpg');
      const siteUri = await uploadDraftPhoto(entry, entry.siteUri, 'site.jpg');
      const additionalUrls = [];
      const extras = entry.additionalPhotoUris || [];
      for (let i = 0; i < extras.length; i++) {
        additionalUrls.push(await uploadDraftPhoto(entry, extras[i], `port${i}.jpg`));
      }

      await fieldChecksAPI.submit({
        nap_id: entry.napId,
        selfie_photo_url: selfieUri,
        site_photo_url: siteUri,
        latitude: entry.latitude ?? null,
        longitude: entry.longitude ?? null,
        accuracy_m: entry.accuracy_m ?? null,
        issues: entry.issues || [],
        additional_photo_urls: additionalUrls,
      });

      await removeFieldCheckDraft(entry.localId);

      // Captured files are no longer needed once the server has copies.
      const uris = [entry.selfieUri, entry.siteUri, ...extras].filter(Boolean);
      for (const uri of uris) {
        try {
          await FileSystem.deleteAsync(uri, { idempotent: true });
        } catch (e) {
          console.warn('Failed to delete synced field-check photo:', e.message);
        }
      }
    } catch (error) {
      if (error.response?.status === 429 || error.response?.status === 400) {
        await removeFieldCheckDraft(entry.localId);
        continue;
      }
      await incrementFieldCheckRetry(entry.localId);
      if (entry.retryCount >= 3) {
        await removeFieldCheckDraft(entry.localId);
      }
      break;
    }
  }
};

const processQueue = async () => {
  if (isSyncing) return;
  
  const isConnected = await checkConnection();
  if (!isConnected) return;
  
  isSyncing = true;
  let processedCount = 0;
  
  try {
    const queue = await getQueue();
    
    for (const entry of queue) {
      try {
        const isConnectedNow = await checkConnection();
        if (!isConnectedNow) break;
        
        const photoInfo = await FileSystem.getInfoAsync(entry.photoPath);
        if (!photoInfo.exists) {
          await removeFromQueue(entry.localId);
          continue;
        }
        
        const formData = new FormData();
        formData.append('photo', {
          uri: entry.photoPath,
          type: 'image/jpeg',
          name: 'selfie.jpg'
        });
        formData.append('user_id', entry.userId);
        formData.append('status', entry.status);
        formData.append('timestamp', entry.timestamp);
        
        if (entry.latitude && entry.longitude) {
          formData.append('latitude', entry.latitude);
          formData.append('longitude', entry.longitude);
        }
        
        await attendanceAPI.submit(formData);
        
        await removeFromQueue(entry.localId);
        
        try {
          await FileSystem.deleteAsync(entry.photoPath, { idempotent: true });
        } catch (e) {
          console.warn('Failed to delete synced photo:', e.message);
        }
        
        processedCount++;
        
      } catch (error) {
        if (error.response?.status === 429 || error.response?.status === 400) {
          await removeFromQueue(entry.localId);
          continue;
        }
        
        await incrementRetry(entry.localId);
        
        if (entry.retryCount >= 3) {
          await removeFromQueue(entry.localId);
        }
        
        break;
      }
    }

    // Clock entries first, then any field checks saved offline.
    await processFieldCheckQueue();

    if (processedCount > 0) {
      notifyListeners('completed', processedCount);
    }
    
  } catch (error) {
    console.error('Sync error:', error);
    notifyListeners('error', 0);
  } finally {
    isSyncing = false;
  }
};

const startSyncOnConnect = () => {
  const { addListener } = require('./network');
  return addListener(async (isConnected) => {
    if (isConnected) {
      await processQueue();
    }
  });
};

const syncOnStartup = async () => {
  setTimeout(async () => {
    await processQueue();
  }, 2000);
};

export { processQueue, startSyncOnConnect, syncOnStartup, addSyncListener, isSyncing };
export default { processQueue, startSyncOnConnect, syncOnStartup, addSyncListener };
