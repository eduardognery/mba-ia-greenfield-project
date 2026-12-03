import { DomainException } from '../../common/exceptions/domain.exception';

export class VideoNotRetryableException extends DomainException {
  constructor() {
    super('VIDEO_NOT_RETRYABLE', 409, 'Video processing cannot be retried');
  }
}
