import { useEffect, useState } from 'react';

type Permissioned = typeof DeviceOrientationEvent & { requestPermission?: () => Promise<'granted' | 'denied'> };

let granted = false;
/** iOS: motion access has to be asked for again after every launch. */
export const motionNeedsTap = () => !granted && typeof DeviceOrientationEvent !== 'undefined' && !!(DeviceOrientationEvent as Permissioned).requestPermission;

/** iOS asks for motion access and only from a tap. Resolves false when it is refused or missing. */
export async function askMotion(): Promise<boolean> {
  if (typeof DeviceOrientationEvent === 'undefined') return false;
  const ask = (DeviceOrientationEvent as Permissioned).requestPermission;
  if (!ask) return true;
  try {
    return (granted = (await ask.call(DeviceOrientationEvent)) === 'granted');
  } catch {
    return false;
  }
}

/** Roll of the screen against gravity, degrees; 0 = level. Pure. */
export function rollOf(beta: number, gamma: number, screenAngle: number): number {
  const b = (beta * Math.PI) / 180, g = (gamma * Math.PI) / 180;
  const roll = (Math.atan2(Math.cos(b) * Math.sin(g), Math.sin(b)) * 180) / Math.PI + screenAngle;
  return ((((roll + 180) % 360) + 360) % 360) - 180;
}

export function useLevel(on: boolean): number | null {
  const [roll, setRoll] = useState<number | null>(null);
  useEffect(() => {
    if (!on) return setRoll(null);
    let last = 0, smooth: number | null = null;
    const h = (e: DeviceOrientationEvent) => {
      if (e.beta === null || e.gamma === null) return;
      const r = rollOf(e.beta, e.gamma, screen.orientation?.angle ?? (window as { orientation?: number }).orientation ?? 0);
      smooth = smooth === null || Math.abs(r - smooth) > 90 ? r : smooth + (r - smooth) * 0.25;
      if (e.timeStamp - last < 33) return;
      last = e.timeStamp;
      setRoll(Math.round(smooth * 10) / 10);
    };
    window.addEventListener('deviceorientation', h);
    return () => window.removeEventListener('deviceorientation', h);
  }, [on]);
  return roll;
}
