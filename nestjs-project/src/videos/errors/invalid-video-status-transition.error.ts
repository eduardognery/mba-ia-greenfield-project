import { VideoStatus } from '../entities/video-status.enum';

export class InvalidVideoStatusTransitionError extends Error {
  constructor(currentStatus: VideoStatus, requestedStatus: VideoStatus) {
    super(
      `Video status cannot transition from ${currentStatus} to ${requestedStatus}`,
    );
    this.name = InvalidVideoStatusTransitionError.name;
  }
}
