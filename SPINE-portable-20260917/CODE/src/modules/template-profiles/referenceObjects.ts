import type { TemplateProductionProfile } from '../role-production/contracts/profile.ts';
import type { ReferenceObject } from '../frame-capture/separatedReferences.ts';

export type TemplateReferenceObject = ReferenceObject & { weaponId: string; name: string };

export function templateReferenceObjects(profile: TemplateProductionProfile): TemplateReferenceObject[] {
  return profile.weaponProfiles.flatMap((weapon) => {
    const components = profile.deliveryComponents.filter((component) => weapon.componentIds.includes(component.componentId));
    // 216 原件逐件复核：gongxia 是箭袋+袋内箭，不是独立发射箭。
    // 保留既有 weaponId/requirement owner，只将独立整图参考职责分开。
    const quiver = profile.templateId === '216火攻兵1' && weapon.weaponId === 'weapon-object:arrow'
      ? components.find((component) => component.evidenceRefs.includes('asset://216火攻兵1/images/gongxia.png#sha256-171e1920fb1ef7e82afef82cd25aec9e5d211e066368a5f36d99e7f68c49fa39')) : null;
    const groups = quiver ? [components.filter((component) => component !== quiver), [quiver]] : [components];
    return groups.filter((group) => group.length).map((group) => ({
      objectId: quiver && group.includes(quiver) ? `${weapon.weaponId}:quiver` : weapon.weaponId,
      weaponId: weapon.weaponId,
      name: quiver && group.includes(quiver) ? '完整箭袋与袋内箭' : quiver ? '完整独立箭矢' : group.map((component) => component.name).join('、'),
      componentIds: group.map((component) => component.componentId).sort(),
      useIds: [...new Set(group.flatMap((component) => component.useIds))].sort(),
    }));
  });
}
