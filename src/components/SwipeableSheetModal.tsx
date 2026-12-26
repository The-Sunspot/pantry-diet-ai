import React, {
  createContext,
  forwardRef,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  Animated,
  Dimensions,
  GestureResponderEvent,
  Keyboard,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  ScrollViewProps,
  StyleSheet,
  useAnimatedValue,
  View,
} from 'react-native';

const SCREEN_W = Dimensions.get('window').width;
const SCREEN_H = Dimensions.get('window').height;

interface SheetGestureTracker {
  scrollY: number;
  isOverflowing: boolean;
  inHorizontalStrip: boolean;
  gestureAxis: 'x' | 'y' | null;
  sheetTopY: number;
  closing: boolean;
  startX: number;
  startY: number;
  lastX: number;
  lastY: number;
  lastTime: number;
  vx: number;
  vy: number;
}

interface SheetGestureContextValue {
  reportScrollY: (y: number) => void;
  reportOverflow: (overflows: boolean) => void;
  setHorizontalSubScrollTouching: (touching: boolean) => void;
}

const SheetGestureContext = createContext<SheetGestureContextValue | null>(null);

interface SwipeableSheetModalProps {
  visible: boolean;
  onClose: () => void;
  heightPercent?: number;
  children: React.ReactNode;
}

export function SwipeableSheetModal({
  visible,
  onClose,
  heightPercent = 93,
  children,
}: SwipeableSheetModalProps) {
  const [mounted, setMounted] = useState(visible);
  if (visible && !mounted) {
    setMounted(true);
  }

  const translateX = useAnimatedValue(0);
  const translateY = useAnimatedValue(SCREEN_H);
  const backdropOpacity = useAnimatedValue(0);

  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  const trackerRef = useRef<SheetGestureTracker>({
    scrollY: 0,
    isOverflowing: false,
    inHorizontalStrip: false,
    gestureAxis: null,
    sheetTopY: SCREEN_H * (1 - heightPercent / 100),
    closing: false,
    startX: 0,
    startY: 0,
    lastX: 0,
    lastY: 0,
    lastTime: 0,
    vx: 0,
    vy: 0,
  });

  const animateOut = useCallback(
    (dir: 'down' | 'right' | 'left' = 'down', notifyParent = true) => {
      if (trackerRef.current.closing) return;
      trackerRef.current.closing = true;
      Keyboard.dismiss();

      const slideAnim =
        dir === 'right'
          ? Animated.timing(translateX, {
              toValue: SCREEN_W,
              duration: 175,
              useNativeDriver: true,
            })
          : dir === 'left'
          ? Animated.timing(translateX, {
              toValue: -SCREEN_W,
              duration: 175,
              useNativeDriver: true,
            })
          : Animated.timing(translateY, {
              toValue: SCREEN_H,
              duration: 190,
              useNativeDriver: true,
            });

      Animated.parallel([
        slideAnim,
        Animated.timing(backdropOpacity, {
          toValue: 0,
          duration: 165,
          useNativeDriver: true,
        }),
      ]).start(() => {
        setMounted(false);
        trackerRef.current.closing = false;
        if (notifyParent) {
          onCloseRef.current();
        }
      });
    },
    [backdropOpacity, translateX, translateY]
  );

  useEffect(() => {
    if (visible) {
      trackerRef.current.closing = false;
      trackerRef.current.scrollY = 0;
      trackerRef.current.isOverflowing = false;
      trackerRef.current.inHorizontalStrip = false;

      translateX.setValue(0);
      translateY.setValue(SCREEN_H * 0.72);
      backdropOpacity.setValue(0);

      Animated.parallel([
        Animated.spring(translateY, {
          toValue: 0,
          useNativeDriver: true,
          speed: 22,
          bounciness: 2,
        }),
        Animated.timing(backdropOpacity, {
          toValue: 1,
          duration: 180,
          useNativeDriver: true,
        }),
      ]).start();
    } else if (mounted && !trackerRef.current.closing) {
      animateOut('down', false);
    }
  }, [animateOut, backdropOpacity, mounted, translateX, translateY, visible]);

  const handleTouchStartCapture = (evt: GestureResponderEvent) => {
    const { pageX, pageY, timestamp } = evt.nativeEvent;
    const t = trackerRef.current;
    t.startX = pageX;
    t.startY = pageY;
    t.lastX = pageX;
    t.lastY = pageY;
    t.lastTime = timestamp || Date.now();
    t.vx = 0;
    t.vy = 0;
    t.gestureAxis = null;
  };

  const handleMoveShouldSetResponderCapture = (
    evt: GestureResponderEvent
  ): boolean => {
    const t = trackerRef.current;
    if (t.closing) return false;
    const { pageX, pageY } = evt.nativeEvent;
    const dx = pageX - t.startX;
    const dy = pageY - t.startY;
    const absDx = Math.abs(dx);
    const absDy = Math.abs(dy);

    // 1. 左右横滑退出（不在横向胶囊滚动条上时全局生效）
    if (!t.inHorizontalStrip && absDx > 14 && absDx > absDy * 1.25) {
      t.gestureAxis = 'x';
      return true;
    }

    // 2. 轻拉下滑退出（起点在顶部标题栏、或内容未满一屏、或列表已处于最顶部时生效）
    const startedInTopHeader = t.startY - t.sheetTopY < 84;
    const canPullDownSheet =
      startedInTopHeader || !t.isOverflowing || t.scrollY <= 2;

    if (canPullDownSheet && dy > 12 && dy > absDx * 1.2) {
      t.gestureAxis = 'y';
      return true;
    }

    return false;
  };

  const handleResponderMove = (evt: GestureResponderEvent) => {
    const t = trackerRef.current;
    const { pageX, pageY, timestamp } = evt.nativeEvent;
    const now = timestamp || Date.now();
    const dt = Math.max(1, now - t.lastTime);
    t.vx = (pageX - t.lastX) / dt;
    t.vy = (pageY - t.lastY) / dt;
    t.lastX = pageX;
    t.lastY = pageY;
    t.lastTime = now;

    const dx = pageX - t.startX;
    const dy = pageY - t.startY;

    if (t.gestureAxis === 'x') {
      translateX.setValue(dx);
      const progress = Math.min(1, Math.abs(dx) / SCREEN_W);
      backdropOpacity.setValue(1 - progress * 0.65);
    } else if (t.gestureAxis === 'y') {
      const clampedDy = Math.max(0, dy);
      translateY.setValue(clampedDy);
      const progress = Math.min(1, clampedDy / (SCREEN_H * 0.55));
      backdropOpacity.setValue(1 - progress * 0.65);
    }
  };

  const handleResponderRelease = (evt: GestureResponderEvent) => {
    const t = trackerRef.current;
    const axis = t.gestureAxis;
    t.gestureAxis = null;

    const dx = evt.nativeEvent.pageX - t.startX;
    const dy = evt.nativeEvent.pageY - t.startY;

    if (axis === 'x') {
      if (dx > 55 || t.vx > 0.32) {
        animateOut('right', true);
        return;
      }
      if (dx < -55 || t.vx < -0.32) {
        animateOut('left', true);
        return;
      }
      Animated.parallel([
        Animated.spring(translateX, {
          toValue: 0,
          useNativeDriver: true,
          speed: 26,
          bounciness: 3,
        }),
        Animated.timing(backdropOpacity, {
          toValue: 1,
          duration: 120,
          useNativeDriver: true,
        }),
      ]).start();
    } else if (axis === 'y') {
      if (dy > 56 || t.vy > 0.32) {
        animateOut('down', true);
        return;
      }
      Animated.parallel([
        Animated.spring(translateY, {
          toValue: 0,
          useNativeDriver: true,
          speed: 26,
          bounciness: 3,
        }),
        Animated.timing(backdropOpacity, {
          toValue: 1,
          duration: 120,
          useNativeDriver: true,
        }),
      ]).start();
    }
  };

  const handleResponderTerminate = () => {
    trackerRef.current.gestureAxis = null;
    Animated.spring(translateX, {
      toValue: 0,
      useNativeDriver: true,
    }).start();
    Animated.spring(translateY, {
      toValue: 0,
      useNativeDriver: true,
    }).start();
  };

  const ctxValue = useMemo<SheetGestureContextValue>(
    () => ({
      reportScrollY: (y: number) => {
        trackerRef.current.scrollY = y;
      },
      reportOverflow: (ov: boolean) => {
        trackerRef.current.isOverflowing = ov;
      },
      setHorizontalSubScrollTouching: (touching: boolean) => {
        trackerRef.current.inHorizontalStrip = touching;
      },
    }),
    []
  );

  if (!mounted) return null;

  return (
    <Modal
      visible={mounted}
      transparent
      animationType="none"
      onRequestClose={() => animateOut('down', true)}
    >
      <SheetGestureContext.Provider value={ctxValue}>
        <View style={styles.overlay}>
          <Animated.View
            style={[styles.backdrop, { opacity: backdropOpacity }]}
          >
            <Pressable
              style={styles.backdropHit}
              onPress={() => animateOut('down', true)}
            />
          </Animated.View>

          <Animated.View
            onTouchStart={handleTouchStartCapture}
            onMoveShouldSetResponderCapture={handleMoveShouldSetResponderCapture}
            onResponderMove={handleResponderMove}
            onResponderRelease={handleResponderRelease}
            onResponderTerminate={handleResponderTerminate}
            onLayout={(e) => {
              trackerRef.current.sheetTopY = e.nativeEvent.layout.y;
            }}
            style={[
              styles.sheet,
              {
                height: `${heightPercent}%`,
                transform: [{ translateX }, { translateY }],
              },
            ]}
          >
            <View style={styles.handleZone}>
              <View style={styles.handlePill} />
            </View>
            <KeyboardAvoidingView
              style={{ flex: 1 }}
              behavior={Platform.OS === 'ios' ? 'padding' : undefined}
            >
              {children}
            </KeyboardAvoidingView>
          </Animated.View>
        </View>
      </SheetGestureContext.Provider>
    </Modal>
  );
}

export const SheetScrollView = forwardRef<
  React.ComponentRef<typeof ScrollView>,
  ScrollViewProps
>(function SheetScrollView(props, ref) {
  const ctx = useContext(SheetGestureContext);
  const [viewportH, setViewportH] = useState(0);
  const [contentH, setContentH] = useState(0);

  const overflows = viewportH > 0 && contentH > viewportH + 6;

  useEffect(() => {
    ctx?.reportOverflow(overflows);
    if (!overflows) {
      ctx?.reportScrollY(0);
    }
  }, [overflows, ctx]);

  return (
    <ScrollView
      {...props}
      ref={ref}
      scrollEnabled={
        props.scrollEnabled !== undefined ? props.scrollEnabled : overflows
      }
      bounces={false}
      alwaysBounceVertical={false}
      scrollEventThrottle={16}
      onLayout={(e) => {
        setViewportH(e.nativeEvent.layout.height);
        props.onLayout?.(e);
      }}
      onContentSizeChange={(w, h) => {
        setContentH(h);
        props.onContentSizeChange?.(w, h);
      }}
      onScroll={(e) => {
        ctx?.reportScrollY(e.nativeEvent.contentOffset.y);
        props.onScroll?.(e);
      }}
    />
  );
});

export function SheetHorizontalScroll(props: ScrollViewProps) {
  const ctx = useContext(SheetGestureContext);
  return (
    <ScrollView
      {...props}
      horizontal
      showsHorizontalScrollIndicator={false}
      onTouchStart={(e) => {
        ctx?.setHorizontalSubScrollTouching(true);
        props.onTouchStart?.(e);
      }}
      onTouchEnd={(e) => {
        ctx?.setHorizontalSubScrollTouching(false);
        props.onTouchEnd?.(e);
      }}
      onTouchCancel={(e) => {
        ctx?.setHorizontalSubScrollTouching(false);
        props.onTouchCancel?.(e);
      }}
      onScrollEndDrag={(e) => {
        ctx?.setHorizontalSubScrollTouching(false);
        props.onScrollEndDrag?.(e);
      }}
    />
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    justifyContent: 'flex-end',
  },
  backdrop: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    backgroundColor: 'rgba(15, 23, 42, 0.42)',
  },
  backdropHit: {
    flex: 1,
  },
  sheet: {
    backgroundColor: '#F8FAFC',
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    overflow: 'hidden',
    shadowColor: '#000',
    shadowOpacity: 0.18,
    shadowRadius: 14,
    shadowOffset: { width: 0, height: -4 },
    elevation: 10,
  },
  handleZone: {
    backgroundColor: '#FFFFFF',
    paddingTop: 8,
    paddingBottom: 2,
    alignItems: 'center',
  },
  handlePill: {
    width: 38,
    height: 4,
    borderRadius: 2,
    backgroundColor: '#CBD5E1',
  },
});
