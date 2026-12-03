export const VIDEO_PROCESSING_QUEUE = 'video-processing';
export const VIDEO_PROCESSING_EVENTS_QUEUE = 'video-processing-events';
export const VIDEO_PROCESSING_REQUESTED = 'video.processing.requested';
export const VIDEO_PROCESSING_COMPLETED = 'video.processing.completed';
export const VIDEO_PROCESSING_FAILED = 'video.processing.failed';
export const SAFE_PROCESSING_FAILURE_REASON =
  'Video processing failed. You can retry processing later.';

export interface VideoProcessingJob {
  videoId: string;
  objectKey: string;
}

export interface VideoProcessingCompletedEvent extends VideoProcessingJob {
  durationSeconds: number;
  width: number;
  height: number;
  format: string;
  thumbnailObjectKey: string;
}

export interface VideoProcessingFailedEvent {
  videoId: string;
  attempt: number;
  failureReason: string;
}
