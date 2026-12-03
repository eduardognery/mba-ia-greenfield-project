import { DomainException } from '../../common/exceptions/domain.exception';

export class UploadIncompleteException extends DomainException {
  constructor() {
    super('UPLOAD_INCOMPLETE', 422, 'The multipart upload is incomplete');
  }
}
