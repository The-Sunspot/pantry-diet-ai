import { Ionicons } from '@expo/vector-icons';
import {
  RecordingPresets,
  requestRecordingPermissionsAsync,
  setAudioModeAsync,
  useAudioRecorder,
} from 'expo-audio';
import React, { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useApp } from '../context/AppContext';
import { transcribeAudioAsync } from '../services/aiService';

interface VoiceRecordButtonProps {
  onTranscribed: (text: string) => void;
  label?: string;
  compact?: boolean;
}

export function VoiceRecordButton({
  onTranscribed,
  label = '点击或按住说话',
  compact = false,
}: VoiceRecordButtonProps) {
  const { providers, routing } = useApp();
  const recorder = useAudioRecorder(RecordingPresets.HIGH_QUALITY);
  const [isRecording, setIsRecording] = useState(false);
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const pressStartRef = useRef<number>(0);
  const toggleLockRef = useRef<boolean>(false);

  useEffect(() => {
    if (!isRecording) return;
    const timer = setInterval(() => {
      setSeconds((s) => s + 1);
    }, 1000);
    return () => clearInterval(timer);
  }, [isRecording]);

  const startRec = async () => {
    try {
      const perm = await requestRecordingPermissionsAsync();
      if (!perm.granted) {
        Alert.alert('需要麦克风权限', '请在 iOS 系统设置中允许访问麦克风以使用语音录入');
        return;
      }
      await setAudioModeAsync({
        allowsRecording: true,
        playsInSilentMode: true,
      });
      await recorder.prepareToRecordAsync();
      setSeconds(0);
      recorder.record();
      setIsRecording(true);
    } catch (err: any) {
      Alert.alert('无法启动录音', err?.message || '请检查麦克风权限');
    }
  };

  const stopAndTranscribe = async () => {
    if (!isRecording) return;
    setIsRecording(false);
    setSeconds(0);
    toggleLockRef.current = false;
    setIsTranscribing(true);
    try {
      await recorder.stop();
      await setAudioModeAsync({
        allowsRecording: false,
        playsInSilentMode: true,
      });
      const uri = recorder.uri;
      if (!uri) {
        throw new Error('未获取到录音文件，请稍后重试');
      }
      const text = await transcribeAudioAsync(uri, providers, routing);
      onTranscribed(text);
    } catch (err: any) {
      Alert.alert('语音识别提示', err?.message || '语音转文字失败，请检查设置中的 API Key');
    } finally {
      setIsTranscribing(false);
    }
  };

  const handlePressIn = () => {
    if (isTranscribing) return;
    pressStartRef.current = Date.now();
    if (!isRecording) {
      startRec();
    } else if (toggleLockRef.current) {
      stopAndTranscribe();
    }
  };

  const handlePressOut = () => {
    if (!isRecording || isTranscribing) return;
    const heldMs = Date.now() - pressStartRef.current;
    // 短按 (<420ms) 自动进入“免按住连续录音”模式，再点一下结束；长按 (>420ms) 松手立即结束识别
    if (heldMs < 420) {
      toggleLockRef.current = true;
    } else if (!toggleLockRef.current) {
      stopAndTranscribe();
    }
  };

  if (compact) {
    return (
      <Pressable
        onPressIn={handlePressIn}
        onPressOut={handlePressOut}
        style={[
          styles.compactBtn,
          isRecording && styles.compactBtnRecording,
          isTranscribing && styles.btnDisabled,
        ]}
      >
        {isTranscribing ? (
          <ActivityIndicator size="small" color="#FFFFFF" />
        ) : (
          <Ionicons
            name={isRecording ? 'stop' : 'mic'}
            size={20}
            color="#FFFFFF"
          />
        )}
        {isRecording && (
          <Text style={styles.compactTimer}>{seconds}s</Text>
        )}
      </Pressable>
    );
  }

  return (
    <Pressable
      onPressIn={handlePressIn}
      onPressOut={handlePressOut}
      style={[
        styles.fullBtn,
        isRecording && styles.fullBtnRecording,
        isTranscribing && styles.btnDisabled,
      ]}
    >
      {isTranscribing ? (
        <View style={styles.row}>
          <ActivityIndicator size="small" color="#FFFFFF" />
          <Text style={styles.fullBtnText}>正在识别语音...</Text>
        </View>
      ) : isRecording ? (
        <View style={styles.row}>
          <View style={styles.redDot} />
          <Text style={styles.fullBtnText}>
            录音中 {seconds}s（松手或再点一下完成）
          </Text>
        </View>
      ) : (
        <View style={styles.row}>
          <Ionicons name="mic" size={20} color="#FFFFFF" />
          <Text style={styles.fullBtnText}>{label}</Text>
        </View>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  fullBtn: {
    backgroundColor: '#16A34A',
    borderRadius: 14,
    paddingVertical: 13,
    paddingHorizontal: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
  fullBtnRecording: {
    backgroundColor: '#DC2626',
  },
  btnDisabled: {
    opacity: 0.75,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  fullBtnText: {
    color: '#FFFFFF',
    fontSize: 15,
    fontWeight: '600',
  },
  redDot: {
    width: 10,
    height: 10,
    borderRadius: 5,
    backgroundColor: '#FEE2E2',
  },
  compactBtn: {
    backgroundColor: '#16A34A',
    minWidth: 44,
    height: 44,
    borderRadius: 22,
    paddingHorizontal: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
  },
  compactBtnRecording: {
    backgroundColor: '#DC2626',
  },
  compactTimer: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '700',
  },
});
