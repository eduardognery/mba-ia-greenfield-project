import { DomainException } from '../../common/exceptions/domain.exception';

export class InvalidVideoUploadRequestException extends DomainException {
  constructor(message = 'Video upload request is invalid') {
    super('VALIDATION_ERROR', 400, message);
  }
}
