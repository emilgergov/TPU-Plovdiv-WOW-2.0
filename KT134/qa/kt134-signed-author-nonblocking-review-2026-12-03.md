# KT134 — проверен пробив в автоматичния маршрут (03.12.2026)

Преди поправката `createKt134EgStage45Bridge.invokeReviewer` отхвърляше всички случаи без потвърден рецензент с `EG_REVIEWER_NOT_CONFIRMED`, дори когато EG Stage4 вече е върнал `authorIntermediate` и `authorIntermediateProof`. `generateStage5Draft` също допускаше само `reviewerIntermediateProof`, въпреки че EG Stage5 поддържа сървърно подписания авторски маршрут.

В изолирания кандидат е добавен път за **съществуващото подписано авторско предложение**; не се генерира резервен текст. Проверяват се ID, ревизия, панел, съдържание и наличен подпис. EG Stage5 трябва да провери криптографски подписа, както преди. КТ133 и production KT125 не се променят.

Локално преминали: 4 нови сценария на реалната bridge функция (reviewer/author/2 отказа), JS syntax, Stage5 size/signature guard, 9 mock Origin contract tests.

Открити стари тестове, които **не преминават върху текущия пакет**: `KT134_guarded_regression_suite.cjs` очаква `draft_ready` без подписано авторско предаване; `test-stage1-resume.cjs` очаква поле `stage`, което текущият код не връща; `run_combined_qa.cjs` реферира липсващи локални файлове; `test_stage45_bridge_contract.cjs` симулира неподписан author intermediate. Те изискват подмяна на остарелите фикстури, не подмяна на реалния договор за подпис.

**НЕ Е ЖИВ ТЕСТ. НЕ Е DEPLOY.** Действителен end-to-end Cloudflare тест остава блокиран, докато KT125 е свързан с production регистъра.