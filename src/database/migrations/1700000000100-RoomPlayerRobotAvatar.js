'use strict';
module.exports = class RoomPlayerRobotAvatar1700000000100 {
  name = 'RoomPlayerRobotAvatar1700000000100';
  async up(queryRunner) {
    await queryRunner.query('ALTER TABLE "room_players" ADD COLUMN IF NOT EXISTS "robotAvatar" varchar(255)');
  }
  async down(queryRunner) {
    await queryRunner.query('ALTER TABLE "room_players" DROP COLUMN IF EXISTS "robotAvatar"');
  }
};
