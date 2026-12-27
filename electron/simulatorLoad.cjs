// What iOS does for itself after a start: wallpaper previews, News, Mail, syncing and
// coaching. Nothing here answers to an app, as the jobs behind Siri or Game Center do.
const NEEDLESS_JOBS = [
  'PosterBoard',
  'Safari.passwordbreachd',
  'SafariBookmarksSyncAgent',
  'activityawardsd',
  'amsengagementd',
  'biomesyncd',
  'email.maild',
  'fitnesscoachingd',
  'fitnessintelligenced',
  'geoanalyticsd',
  'icloudmailagent',
  'intelligencetasksd',
  'jetpackassetd',
  'knowledgeconstructiond',
  'nanoprefsyncd.2',
  'newsd',
  'photoanalysisd',
  'proactiveeventtrackerd',
  'spotlightknowledged',
  'triald',
];
const AT_ONCE = 6;
// How `launchctl` ends when the device's iOS has no such job.
const NO_SUCH_JOB = 3;

/**
 * Takes needless jobs off a simulator that is starting, until its next start. They
 * would otherwise keep about five of the Mac's cores busy for minutes.
 */
async function lightenStart(simctl, udid) {
  const left = NEEDLESS_JOBS.map((name) => `user/${process.getuid()}/com.apple.${name}`);
  async function removeRest() {
    for (let job = left.shift(); job; job = left.shift()) {
      try {
        await simctl('spawn', udid, 'launchctl', 'bootout', job);
      } catch (error) {
        if (error.cause?.code !== NO_SUCH_JOB) throw error;
      }
    }
  }
  await Promise.all(Array.from({ length: AT_ONCE }, removeRest));
}

module.exports = { lightenStart };
