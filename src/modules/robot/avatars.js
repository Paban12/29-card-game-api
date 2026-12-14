'use strict';
/** Fixed robot avatar catalog. The same keys are rendered as inline SVG in admin-app and player-app. */
const ROBOT_AVATARS = Array.from({ length: 12 }, (_, i) => `robot-${i + 1}`);
const isRobotAvatar = (k) => ROBOT_AVATARS.includes(k);
module.exports = { ROBOT_AVATARS, isRobotAvatar };
