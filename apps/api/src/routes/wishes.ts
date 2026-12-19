import type { FastifyReply } from 'fastify';
import type { AnniversaryService } from '../anniversaries/anniversaries.ts';
import type { WishService } from '../wishes/wishes.ts';
import type { ContractRequest } from './contract.ts';
import { answer, userOf } from './space-records.ts';

// Wishes, gift ideas and gifts (wishes-and-gifts ADR, gift-ideas ADR). Run after
// requireUser; the author and actor are always the session's user. A gift's occasion may be
// an anniversary, which the anniversaries service checks and names before the wish service
// stores it (anniversaries D4).
export function wishHandlers(services: { wishes: WishService; anniversaries: AnniversaryService }) {
  const { wishes, anniversaries } = services;

  return {
    async wishes(request: ContractRequest<'wishes'>, reply: FastifyReply) {
      return answer(reply, await wishes.view(userOf(request)));
    },
    async createWish(request: ContractRequest<'createWish'>, reply: FastifyReply) {
      const wish = await wishes.createWish(userOf(request), request.body);
      return answer(reply, typeof wish === 'string' ? wish : { wish });
    },
    async editWish(request: ContractRequest<'editWish'>, reply: FastifyReply) {
      const wish = await wishes.editWish(userOf(request), request.params.wishId, request.body);
      return answer(reply, typeof wish === 'string' ? wish : { wish });
    },
    async deleteWish(request: ContractRequest<'deleteWish'>, reply: FastifyReply) {
      const deleted = await wishes.deleteWish(
        userOf(request),
        request.params.wishId,
        request.body.requestId,
      );
      return answer(reply, deleted === true ? { deleted } : deleted);
    },
    async receiveWish(request: ContractRequest<'receiveWish'>, reply: FastifyReply) {
      const { wishId } = request.params;
      return answer(
        reply,
        await wishes.toWall(userOf(request), 'receive', wishId, request.body.requestId, new Date()),
      );
    },
    async giveWish(request: ContractRequest<'giveWish'>, reply: FastifyReply) {
      const { wishId } = request.params;
      return answer(
        reply,
        await wishes.toWall(userOf(request), 'give', wishId, request.body.requestId, new Date()),
      );
    },
    async setIdeaWant(request: ContractRequest<'setIdeaWant'>, reply: FastifyReply) {
      const wish = await wishes.setIdeaWant(
        userOf(request),
        request.params.wishId,
        request.body,
        new Date(),
      );
      return answer(reply, typeof wish === 'string' ? wish : { wish });
    },
    async openWishThread(request: ContractRequest<'openWishThread'>, reply: FastifyReply) {
      const thread = await wishes.openThread(userOf(request), request.params.wishId);
      return answer(reply, typeof thread === 'string' ? thread : { thread });
    },
    async wishThread(request: ContractRequest<'wishThread'>, reply: FastifyReply) {
      const view = await wishes.openThreadView(userOf(request), request.params.threadId);
      if (typeof view === 'string') return answer(reply, view);
      return answer(reply, {
        ...view,
        state: Buffer.from(view.state).toString('base64'),
        bindings: [...view.bindings].map(([clientId, userId]) => ({ clientId, userId })),
      });
    },
    async recordGift(request: ContractRequest<'recordGift'>, reply: FastifyReply) {
      const caller = userOf(request);
      const { anniversaryId, ...body } = request.body;
      const anniversary =
        anniversaryId === null ? null : await anniversaries.occasion(caller, anniversaryId);
      if (anniversary === 'NOT_FOUND') return answer(reply, anniversary);
      const gift = await wishes.recordGift(caller, { ...body, anniversary }, new Date());
      return answer(reply, typeof gift === 'string' ? gift : { gift });
    },
    async editGift(request: ContractRequest<'editGift'>, reply: FastifyReply) {
      const gift = await wishes.editGift(userOf(request), request.params.giftId, request.body);
      return answer(reply, typeof gift === 'string' ? gift : { gift });
    },
    async deleteGift(request: ContractRequest<'deleteGift'>, reply: FastifyReply) {
      const deleted = await wishes.deleteGift(
        userOf(request),
        request.params.giftId,
        request.body.requestId,
      );
      return answer(reply, deleted === true ? { deleted } : deleted);
    },
    async saveGiftCard(request: ContractRequest<'saveGiftCard'>, reply: FastifyReply) {
      const gift = await wishes.saveCard(userOf(request), request.params.giftId, request.body);
      return answer(reply, typeof gift === 'string' ? gift : { gift });
    },
    async setGiftDate(request: ContractRequest<'setGiftDate'>, reply: FastifyReply) {
      const gift = await wishes.setGift(
        userOf(request),
        request.params.giftId,
        { kind: 'set_date', date: request.body.date },
        request.body.requestId,
        new Date(),
      );
      return answer(reply, typeof gift === 'string' ? gift : { gift });
    },
    async setGiftOccasion(request: ContractRequest<'setGiftOccasion'>, reply: FastifyReply) {
      const caller = userOf(request);
      const { occasion, anniversaryId, requestId } = request.body;
      const anniversary =
        anniversaryId === null ? null : await anniversaries.occasion(caller, anniversaryId);
      if (anniversary === 'NOT_FOUND') return answer(reply, anniversary);
      const gift = await wishes.setGift(
        caller,
        request.params.giftId,
        { kind: 'set_occasion', occasion, anniversary },
        requestId,
        new Date(),
      );
      return answer(reply, typeof gift === 'string' ? gift : { gift });
    },
  };
}
