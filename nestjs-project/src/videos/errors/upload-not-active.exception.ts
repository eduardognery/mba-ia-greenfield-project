import { DomainException } from '../../common/exceptions/domain.exception';

export class UploadNotActiveException extends DomainException {
  constructor() {
    super('UPLOAD_NOT_ACTIVE', 409, 'The video upload is not active');
  }
}
