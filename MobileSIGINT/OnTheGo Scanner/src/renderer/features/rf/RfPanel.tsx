import React from 'react';

import { useRfStream } from '../../hooks/useRfStream';
import { useSettings } from '../../hooks/useSettings';

import { EnhancedRfSpectrum } from './EnhancedRfSpectrum';
import { EnhancedRfWaterfall } from './EnhancedRfWaterfall';
import { RfControls } from './RfControls';

export const RfPanel: React.FC = () => {
  const frame = useRfStream();
  const { settings } = useSettings();

  // A sweep moves the frequency axis. Never draw previous frequencies
  // under new labels, including in hold mode or waterfall history.
  const axis = frame ? frame.startHz + '-' + frame.binSizeHz : 'idle';
  return (
    <div className="rf-panel">
      <RfControls frame={frame} />
      <div className="rf-panel__section">
        <EnhancedRfSpectrum key={axis} frame={frame} />
      </div>
      <div className="rf-panel__section">
        <EnhancedRfWaterfall
          key={axis}
          frame={frame}
          maxRows={settings?.performance.waterfallMaxRows ?? 100}
        />
      </div>
    </div>
  );
};
