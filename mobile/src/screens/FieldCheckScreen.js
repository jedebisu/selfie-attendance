import React, { useState, useCallback } from 'react';
import {
  ScrollView, View, Text, TouchableOpacity, TextInput,
  Image, ActivityIndicator, StyleSheet, Alert,
} from 'react-native';
import { useNavigation, useRoute } from '@react-navigation/native';
import { useAuth } from '../context/AuthContext';
import { fieldChecksAPI, napsAPI, api } from '../services/api';
import {
  addFieldCheckDraft, getFieldCheckDraftCount,
} from '../services/offlineQueue';
import { checkConnection } from '../services/network';

// Starter issue list — adjust to match what field techs actually encounter.
const ISSUE_TYPES = [
  { id: 'cabinet_damaged', label: 'Cabinet damaged' },
  { id: 'fiber_cut', label: 'Fiber cut' },
  { id: 'water_ingress', label: 'Water ingress' },
  { id: 'no_ports', label: 'Full · no ports' },
  { id: 'access_blocked', label: 'Access blocked' },
  { id: 'label_missing', label: 'Label missing' },
  { id: 'other', label: 'Other' },
  { id: 'high_loss', label: 'High Loss NAP' },
];

const SEVERITIES = [
  { id: 'minor', label: 'Minor', color: '#22c55e' },
  { id: 'major', label: 'Major', color: '#e1a700' },
  { id: 'critical', label: 'Critical', color: '#b3261e' },
];

export default function FieldCheckScreen() {
  const { user } = useAuth();
  const navigation = useNavigation();
  const route = useRoute();

  // Allow being opened with a pre-selected NAP (e.g. from the NAP map).
  const initialNapId = route.params?.napId || '';
  const initialNapLabel = route.params?.napLabel || '';

  const [napId, setNapId] = useState(initialNapId);
  const [napLabel, setNapLabel] = useState(initialNapLabel);
  const [searchResults, setSearchResults] = useState([]);
  const [selfieUri, setSelfieUri] = useState(null);
  const [selfieLocation, setSelfieLocation] = useState(null);
  const [siteUri, setSiteUri] = useState(null);
  const [siteLocation, setSiteLocation] = useState(null);
  const [selectedIssues, setSelectedIssues] = useState([]);
  const [severity, setSeverity] = useState('');
  const [notes, setNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [uploading, setUploading] = useState(0); // count of photos uploading (0=selfie, 1=site, 2+=port)
  const [additionalPhotoUris, setAdditionalPhotoUris] = useState([]);
  const [draftSaved, setDraftSaved] = useState(false);

  const toggleIssue = (id) => {
    setSelectedIssues((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const handleNapSearch = useCallback(async (text) => {
    if (!text || text.length < 2) {
      setSearchResults([]);
      return;
    }
    try {
      const data = await napsAPI.search({ q: text, limit: 8 });
      const naps = data.naps || data || [];
      setSearchResults(
        naps.map((n) => ({
          id: n.nap_id,
          label: [n.barangay_name, n.city_name]
            .filter(Boolean)
            .join(', ') || n.building_served || n.nap_id,
        }))
      );
    } catch (e) {
      setSearchResults([]);
    }
  }, []);

  const selectNap = (nap) => {
    setNapId(nap.id);
    setNapLabel(nap.label);
    setSearchResults([]);
  };

  const takePhoto = async (kind, replaceIndex = null) => {
    navigation.navigate('Camera', {
      onResult: ({ uri, latitude, longitude }) => {
        if (kind === 'selfie') {
          setSelfieUri(uri);
          setSelfieLocation({ latitude, longitude });
        } else if (kind === 'site') {
          setSiteUri(uri);
          setSiteLocation({ latitude, longitude });
        } else if (kind === 'port') {
          setAdditionalPhotoUris((prev) => {
            if (replaceIndex === null) return [...prev, uri];
            const next = [...prev];
            next[replaceIndex] = uri;
            return next;
          });
        }
      },
    });
  };

  const uploadPhoto = async (uri, kind, idx) => {
    const formData = new FormData();
    formData.append('photo', {
      uri,
      type: 'image/jpeg',
      name: `${kind}${idx}.jpg`,
    });
    const location = kind === 'selfie' ? selfieLocation : kind === 'site' ? siteLocation : null;
    if (location?.latitude) formData.append('latitude', String(location.latitude));
    if (location?.longitude) formData.append('longitude', String(location.longitude));
    formData.append('timestamp', new Date().toISOString());

    const response = await api.post('/field-checks/upload-photo', formData, {
      headers: { 'Content-Type': 'multipart/form-data' },
    });
    return response.data.photo_url;
  };

  const handleSubmit = async () => {
    if (!napId) {
      Alert.alert('Missing NAP', 'Please select a NAP facility.');
      return;
    }
    if (!selfieUri || !siteUri) {
      Alert.alert('Missing photos', 'Please capture both selfie and site photos.');
      return;
    }
    if (!severity) {
      Alert.alert('Missing severity', 'Please select a severity.');
      return;
    }

    setSubmitting(true);
    try {
      const connected = await checkConnection();

      let selfieUrl, siteUrl;
      let additionalUrls = [];
      if (connected) {
        setUploading(1);
        selfieUrl = await uploadPhoto(selfieUri, 'selfie', 0);
        setUploading(2);
        siteUrl = await uploadPhoto(siteUri, 'site', 1);
        // Port photos are uploaded too; a raw file:// URI cannot be opened by
        // the dashboard, so only the returned Cloudinary/HTTP URL is stored.
        for (let i = 0; i < additionalPhotoUris.length; i++) {
          setUploading(3 + i);
          additionalUrls.push(await uploadPhoto(additionalPhotoUris[i], 'port', i));
        }
        setUploading(0);
      } else {
        selfieUrl = selfieUri;
        siteUrl = siteUri;
      }

      const issues = selectedIssues.map((type) => ({
        type,
        severity,
        notes,
      }));

      const payload = {
        nap_id: napId,
        selfie_photo_url: connected ? selfieUrl : null,
        site_photo_url: connected ? siteUrl : null,
        latitude: selfieLocation?.latitude ?? siteLocation?.latitude ?? null,
        longitude: selfieLocation?.longitude ?? siteLocation?.longitude ?? null,
        accuracy_m: null,
        issues,
        additional_photo_urls: additionalUrls,
      };

      if (connected) {
        await fieldChecksAPI.submit(payload);
        setDraftSaved(false);
        navigation.navigate('FieldCheckComplete', {
          napId,
          napLabel,
          issueCount: issues.length,
          photoCount: 2,
          additionalPhotos: additionalPhotoUris.length,
        });
      } else {
        await addFieldCheckDraft({
          napId,
          selfieUri,
          siteUri,
          additionalPhotoUris,
          issues,
          severity,
          notes,
          latitude: payload.latitude,
          longitude: payload.longitude,
        });
        setDraftSaved(true);
        Alert.alert(
          'Saved offline',
          'Field check saved locally. It will sync when you are back online.',
          [{ text: 'OK', onPress: () => navigation.navigate('FieldCheckComplete', {
            napId, napLabel, issueCount: issues.length, photoCount: 2, offline: true
          }) }]
        );
      }
    } catch (error) {
      // Fall back to saving as draft on any submission error.
      try {
        await addFieldCheckDraft({
          napId,
          selfieUri,
          siteUri,
          additionalPhotoUris,
          issues: selectedIssues.map((type) => ({ type, severity, notes })),
          severity,
          notes,
          latitude: selfieLocation?.latitude ?? siteLocation?.latitude ?? null,
          longitude: selfieLocation?.longitude ?? siteLocation?.longitude ?? null,
        });
        setDraftSaved(true);
        Alert.alert(
          'Saved offline',
          'Could not reach the server. Saved as a local draft.',
          [{ text: 'OK' }]
        );
      } catch (saveErr) {
        Alert.alert('Error', 'Failed to save draft. Please try again.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const canSubmit = Boolean(napId && selfieUri && siteUri && severity);

  return (
    <ScrollView
      style={styles.container}
      contentContainerStyle={styles.content}
      keyboardShouldPersistTaps="handled"
    >
      {/* Header */}
      <View style={styles.headerRow}>
        <TouchableOpacity style={styles.backButton} onPress={() => navigation.goBack()}>
          <Text style={styles.backText}>←</Text>
        </TouchableOpacity>
        <Text style={styles.title}>Field Check</Text>
        <View style={styles.spacer} />
      </View>

      {/* NAP selection */}
      <View style={styles.card}>
        <Text style={styles.label}>NAP Facility</Text>
        <TextInput
          style={styles.input}
          placeholder="Search NAP ID, building, barangay…"
          value={napId}
          onChangeText={(text) => {
            setNapId(text);
            handleNapSearch(text);
          }}
          onFocus={() => handleNapSearch(napId)}
        />
        {searchResults.length > 0 && (
          <View style={styles.searchDropdown}>
            {searchResults.map((r) => (
              <TouchableOpacity
                key={r.id}
                style={styles.searchRow}
                onPress={() => selectNap(r)}
              >
                <Text style={styles.searchRowText}>{r.id}</Text>
                <Text style={styles.searchRowSub}>{r.label}</Text>
              </TouchableOpacity>
            ))}
          </View>
        )}
        {napLabel && (
          <Text style={styles.napSelected}>{napLabel}</Text>
        )}
      </View>

      {/* GPS / location */}
      <View style={styles.card}>
        <Text style={styles.label}>Location</Text>
        <View style={styles.gpsRow}>
          {(selfieLocation || siteLocation) && (
            <>
              <Text style={styles.gpsDot}>●</Text>
              <Text style={styles.gpsText}>
                {(selfieLocation?.latitude ?? siteLocation?.latitude ?? 0).toFixed(4)},
                {(selfieLocation?.longitude ?? siteLocation?.longitude ?? 0).toFixed(4)}
              </Text>
            </>
          )}
          <Text style={styles.gpsAcc}>
            {selfieUri || siteUri ? 'GPS captured' : 'GPS captured on photo'}
          </Text>
        </View>
      </View>

      {/* Photos */}
      <View style={styles.card}>
        <Text style={styles.label}>Photos</Text>
        <View style={styles.photoRow}>
          <PhotoSlot
            kind="selfie"
            label="Selfie — technician at site"
            uri={selfieUri}
            uploading={uploading === 1}
            onTake={() => takePhoto('selfie')}
          />
          <PhotoSlot
            kind="site"
            label="Site — cabinet / condition"
            uri={siteUri}
            uploading={uploading === 2}
            onTake={() => takePhoto('site')}
          />
          {/* Additional port photos */}
          {additionalPhotoUris.map((uri, idx) => (
            <PhotoSlot
              key={idx}
              kind="port"
              label={`Port photo ${idx + 1}`}
              uri={uri}
              uploading={uploading === 3 + idx}
              onTake={() => takePhoto('port', idx)}
            />
          ))}
          {selfieUri && siteUri && additionalPhotoUris.length < 6 && (
            <TouchableOpacity style={styles.takeButton} onPress={() => takePhoto('port')}>
              <Text style={styles.takeText}>+ Add port photo</Text>
            </TouchableOpacity>
          )}
        </View>
      </View>

      {/* Issues */}
      <View style={styles.card}>
        <Text style={styles.label}>Issue type</Text>
        <View style={styles.chipRow}>
          {ISSUE_TYPES.map((issue) => (
            <TouchableOpacity
              key={issue.id}
              style={[
                styles.chip,
                selectedIssues.includes(issue.id) && styles.chipSelected,
              ]}
              onPress={() => toggleIssue(issue.id)}
            >
              <Text style={[styles.chipText, selectedIssues.includes(issue.id) && styles.chipTextSelected]}>
                {issue.label}
              </Text>
            </TouchableOpacity>
          ))}
        </View>

        <Text style={styles.label}>Severity</Text>
        <View style={styles.chipRow}>
          {SEVERITIES.map((s) => (
            <TouchableOpacity
              key={s.id}
              style={[
                styles.chip,
                severity === s.id && { backgroundColor: s.color },
              ]}
              onPress={() => setSeverity(s.id)}
            >
              <Text
                style={[
                  styles.chipText,
                  { color: severity === s.id ? '#fff' : '#666' },
                ]}
              >
                {s.label}
              </Text>
            </TouchableOpacity>
          ))}
        </View>

        <Text style={styles.label}>Notes</Text>
        <TextInput
          style={styles.notes}
          placeholder="What did you find? What parts are needed?"
          value={notes}
          onChangeText={setNotes}
          multiline
          numberOfLines={3}
        />
      </View>

      {/* Submit */}
      <TouchableOpacity
        style={[
          styles.submitButton,
          !canSubmit && styles.submitButtonDisabled,
        ]}
        onPress={canSubmit ? handleSubmit : undefined}
        disabled={!canSubmit}
      >
        {submitting ? (
          <View style={styles.submitLoading}>
            <ActivityIndicator size="small" color="#fff" />
            <Text style={styles.submitButtonText}>Submitting…</Text>
          </View>
        ) : (
          <Text style={styles.submitButtonText}>Submit Field Check</Text>
        )}
      </TouchableOpacity>

      {draftSaved && (
        <View style={styles.draftBanner}>
          <Text style={styles.draftText}>Draft saved — will sync when back online</Text>
        </View>
      )}

      <View style={styles.spacer} />
    </ScrollView>
  );
}

function PhotoSlot({ kind, label, uri, uploading, onTake }) {
  return (
    <View style={styles.photoCard}>
      <Text style={styles.photoLabel}>{label}</Text>
      {uri ? (
        <View style={styles.photoContainer}>
          <Image source={{ uri }} style={styles.photoImage} />
          {uploading && (
            <View style={styles.uploadingBadge}>
              <ActivityIndicator size="small" color="#fff" />
              <Text style={styles.uploadingText}>Uploading…</Text>
            </View>
          )}
          <TouchableOpacity style={styles.retake} onPress={onTake}>
            <Text style={styles.retakeText}>Retake</Text>
          </TouchableOpacity>
        </View>
      ) : (
        <TouchableOpacity style={styles.takeButton} onPress={onTake}>
          <Text style={styles.takeText}>Take photo</Text>
        </TouchableOpacity>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#f5f5f5' },
  content: { padding: 16 },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 16,
  },
  backButton: {
    padding: 6,
  },
  backText: { fontSize: 22, color: '#666' },
  title: {
    fontSize: 18,
    fontWeight: '700',
    color: '#1a1d23',
    marginLeft: 8,
    flex: 1,
  },
  spacer: { flex: 1 },
  card: {
    backgroundColor: '#fff',
    borderRadius: 12,
    padding: 16,
    marginBottom: 12,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.05,
    shadowRadius: 4,
    elevation: 2,
    borderWidth: 1,
    borderColor: '#e5e7eb',
  },
  label: {
    fontSize: 13,
    fontWeight: '600',
    color: '#666',
    textTransform: 'uppercase',
    letterSpacing: 0.5,
    marginBottom: 8,
  },
  input: {
    backgroundColor: '#f9fafb',
    borderWidth: 1,
    borderColor: '#e5e7eb',
    borderRadius: 8,
    padding: 12,
    fontSize: 15,
    color: '#1a1d23',
  },
  searchDropdown: {
    maxHeight: 200,
    backgroundColor: '#fff',
    borderWidth: 1,
    borderColor: '#e5e7eb',
    borderRadius: 8,
    marginTop: 6,
    elevation: 4,
  },
  searchRow: {
    padding: 12,
    flexDirection: 'row',
    justifyContent: 'space-between',
    borderBottomWidth: 1,
    borderBottomColor: '#f3f4f6',
  },
  searchRowText: { fontSize: 14, fontWeight: '600', color: '#1a1d23' },
  searchRowSub: { fontSize: 12, color: '#666' },
  napSelected: {
    fontSize: 13,
    color: '#22c55e',
    fontWeight: '600',
    marginTop: 6,
  },
  gpsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  gpsDot: { color: '#22c55e', fontSize: 10 },
  gpsText: { fontSize: 14, fontVarianNumeric: 'tabular-nums', color: '#1a1d23' },
  gpsAcc: { fontSize: 11, color: '#9ca3af', marginTop: 2 },
  photoRow: { flexDirection: 'row', gap: 10 },
  photoCard: { flex: 1, alignItems: 'center' },
  photoLabel: {
    fontSize: 12,
    color: '#666',
    fontWeight: '600',
    marginBottom: 8,
    textAlign: 'center',
  },
  photoContainer: {
    width: 150,
    height: 150,
    borderRadius: 10,
    overflow: 'hidden',
    position: 'relative',
    backgroundColor: '#f3f4f6',
    marginBottom: 6,
  },
  photoImage: { width: '100%', height: '100%' },
  uploadingBadge: {
    position: 'absolute',
    bottom: 6,
    left: 6,
    backgroundColor: 'rgba(0,0,0,0.6)',
    borderRadius: 6,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 6,
    paddingVertical: 3,
    gap: 6,
  },
  uploadingText: { color: '#fff', fontSize: 10, fontWeight: '600' },
  retake: {
    position: 'absolute',
    top: 6,
    right: 6,
    backgroundColor: 'rgba(0,0,0,0.6)',
    borderRadius: 6,
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  retakeText: { color: '#fff', fontSize: 10, fontWeight: '600' },
  takeButton: {
    width: 150,
    height: 150,
    borderRadius: 10,
    borderWidth: 2,
    borderColor: '#cbd5e1',
    borderStyle: 'dashed',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 6,
    backgroundColor: '#f9fafb',
  },
  takeText: { color: '#9ca3af', fontSize: 12 },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: {
    borderWidth: 1,
    borderColor: '#d1d5db',
    borderRadius: 20,
    paddingHorizontal: 12,
    paddingVertical: 6,
    marginBottom: 6,
  },
  chipSelected: { borderColor: '#b3261e', backgroundColor: '#fdedec' },
  chipText: { fontSize: 12, color: '#374151' },
  chipTextSelected: { color: '#b3261e', fontWeight: '700' },
  notes: {
    backgroundColor: '#f9fafb',
    borderWidth: 1,
    borderColor: '#e5e7eb',
    borderRadius: 8,
    padding: 12,
    fontSize: 14,
    color: '#1a1d23',
    textAlignVertical: 'top',
    minHeight: 80,
  },
  submitButton: {
    backgroundColor: '#18804b',
    borderRadius: 12,
    paddingVertical: 16,
    alignItems: 'center',
    marginTop: 4,
  },
  submitButtonDisabled: {
    backgroundColor: '#cbd5e1',
  },
  submitButtonText: {
    color: '#fff',
    fontSize: 16,
    fontWeight: '600',
  },
  submitLoading: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  draftBanner: {
    backgroundColor: '#fef3c7',
    borderRadius: 8,
    padding: 10,
    marginTop: 10,
    alignItems: 'center',
  },
  draftText: {
    fontSize: 13,
    color: '#92400e',
    fontWeight: '600',
  },
});
