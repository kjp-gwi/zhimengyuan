export const hasReview = text => text.includes("【执梦园代码批注 ");

export async function verifyReview(content, getTarget, dispatch) {
  const before = getTarget();
  const check = {content,threadId: before.threadId,cwd: before.cwd,promise: null};
  dispatch(check);
  if (!check.promise) throw new Error("请重新打开代码变更核对批注，或移除批注后发送");
  await check.promise;
  if (JSON.stringify(before) !== JSON.stringify(getTarget())) throw new Error("对话或草稿已变化，请重新核对后发送");
}
