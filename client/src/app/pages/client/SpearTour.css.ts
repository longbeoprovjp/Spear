import { globalStyle } from '@vanilla-extract/css';
import { color, config } from 'folds';

// Spear: the quick tour's pop-ups (driver.js) in the app's own colours.
const P = '.driver-popover.spear-tour';
globalStyle(P, {
  background: color.Surface.Container,
  color: color.Surface.OnContainer,
  border: `${config.borderWidth.B300} solid ${color.Surface.ContainerLine}`,
  borderRadius: config.radii.R400,
  boxShadow: '0 12px 40px rgba(0, 0, 0, 0.45)',
  padding: config.space.S400,
  maxWidth: 'min(330px, calc(100vw - 24px))',
  fontFamily: 'inherit',
});
globalStyle(`${P} .driver-popover-title`, {
  fontFamily: 'inherit',
  fontSize: '17px',
  lineHeight: 1.35,
  paddingRight: '22px',
});
globalStyle(`${P} .driver-popover-description`, {
  fontFamily: 'inherit',
  fontSize: '14.5px',
  lineHeight: 1.55,
});
globalStyle(`${P} .driver-popover-progress-text, ${P} .driver-popover-close-btn`, {
  fontFamily: 'inherit',
  color: 'inherit',
  opacity: 0.7,
});
globalStyle(`${P} .driver-popover-footer-btn`, {
  background: color.SurfaceVariant.Container,
  color: color.SurfaceVariant.OnContainer,
  border: `${config.borderWidth.B300} solid ${color.SurfaceVariant.ContainerLine}`,
  borderRadius: config.radii.R300,
  padding: '7px 14px',
  fontFamily: 'inherit',
  fontSize: '14px',
  fontWeight: 600,
  lineHeight: 1.3,
  textShadow: 'none',
});
globalStyle(
  `${P} .driver-popover-next-btn, ${P} .driver-popover-next-btn:hover, ${P} .driver-popover-next-btn:focus`,
  {
    background: color.Primary.Main,
    color: color.Primary.OnMain,
    borderColor: 'transparent',
  }
);
(['left', 'right', 'top', 'bottom'] as const).forEach((side) => {
  const name = {
    left: 'borderLeftColor',
    right: 'borderRightColor',
    top: 'borderTopColor',
    bottom: 'borderBottomColor',
  }[side];
  globalStyle(`${P} .driver-popover-arrow-side-${side}`, { [name]: color.Surface.Container });
});
